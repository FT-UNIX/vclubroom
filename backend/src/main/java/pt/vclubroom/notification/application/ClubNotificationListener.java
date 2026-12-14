package pt.vclubroom.notification.application;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.club.events.ClubCreationRequested;
import pt.vclubroom.club.events.ClubRejected;
import pt.vclubroom.club.events.ClubRevivalRequested;
import pt.vclubroom.club.events.ClubRevived;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/**
 * A club's lifecycle: admins review creations and revivals, founders hear the decision, members hear about an
 * archival and a revival, and the student who revived a club hears that it is theirs.
 */
@Component
class ClubNotificationListener {

    private final UserDirectory users;
    private final ClubAuthorization authorization;
    private final ClubCatalog clubs;
    private final NotificationDispatcher dispatcher;

    ClubNotificationListener(UserDirectory users, ClubAuthorization authorization, ClubCatalog clubs,
                             NotificationDispatcher dispatcher) {
        this.users = users;
        this.authorization = authorization;
        this.clubs = clubs;
        this.dispatcher = dispatcher;
    }

    /**
     * #1142, #1185 (club-management "They're told"): someone was removed from a club. Never says who, never "block".
     * A plain removal (no reason) can join again; one with a reason asks to join; a blocked one can't come back unless
     * the club lets them back. What they lose (RSVPs, goals) follows with #985.
     */
    @ApplicationModuleListener
    void on(pt.vclubroom.membership.events.MemberRemoved e) {
        var club = clubs.findById(e.clubId()).orElse(null);
        if (club == null) {
            return;
        }
        StringBuilder body = new StringBuilder();
        if (e.reason() != null) {
            body.append("Reason: ").append(e.reason()).append("\n");
        }
        if (e.note() != null) {
            body.append(e.note()).append("\n");
        }
        if (e.blocked()) {
            body.append("You can't join or ask to join ").append(club.name()).append(" again unless the club lets you back.");
        } else if (e.reason() != null) {
            body.append("To come back, ask to join from the club's page.");
        } else {
            body.append("You can join again from the club's page.");
        }
        if (e.blocked() || e.reason() != null) {
            body.append("\n").append(Recourse.LINE);
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_MEMBERSHIP_REMOVED, "You were removed from " + club.name(),   // NT-T8
            body.toString(), null, Map.of("clubId", e.clubId()),   // #1070 (UXM-138): the notice page, where a review is asked
            "CLUB_MEMBERSHIP_REMOVED:" + e.clubId() + ":" + e.userId() + ":" + e.at().toEpochMilli()), Set.of(e.userId()));
    }

    @ApplicationModuleListener
    void on(ClubCreationRequested e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_CREATION_SUBMITTED, "New club request: " + e.name(),
            "Waiting for your review.", AppLinks.adminApprovals(), Map.of("clubId", e.clubId()),
            "CLUB_CREATION_SUBMITTED:" + e.clubId()), Set.copyOf(users.adminIds()));
    }

    @ApplicationModuleListener
    void on(ClubApproved e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_APPROVED, e.name() + " is approved",
            "Invite people, then say hi in Lounge.", AppLinks.clubSetup(e.slug()), Map.of("clubId", e.clubId()),
            "CLUB_APPROVED:" + e.clubId()), Set.of(e.founderId()));
    }

    @ApplicationModuleListener
    void on(ClubRejected e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_REJECTED, e.name() + " was not approved",
            e.reason(), null, Map.of("clubId", e.clubId()), "CLUB_REJECTED:" + e.clubId()), Set.of(e.founderId()));
    }

    @ApplicationModuleListener
    void on(ClubArchived e) {
        Set<UUID> members = new HashSet<>(authorization.activeMemberIds(e.clubId()));
        members.remove(e.archivedBy());
        String link = clubs.findById(e.clubId()).map(c -> AppLinks.club(c.slug())).orElse(AppLinks.clubs());
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_ARCHIVED, e.name() + " was archived", e.reason(),
            link, Map.of("clubId", e.clubId()), "CLUB_ARCHIVED:" + e.clubId() + ":" + e.endedEra()), members);
    }

    @ApplicationModuleListener
    void on(ClubRevivalRequested e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_REVIVAL_REQUESTED, "Revival request: " + e.clubName(),
            "Waiting for your review.", AppLinks.adminRevivals(), Map.of("clubId", e.clubId()),
            "CLUB_REVIVAL_REQUESTED:" + e.requestId()), Set.copyOf(users.adminIds()));
    }

    /** The members may not include the new owner yet (membership admits them in parallel), so they are told apart. */
    @ApplicationModuleListener
    void on(ClubRevived e) {
        String link = clubs.findById(e.clubId()).map(c -> AppLinks.club(c.slug())).orElse(AppLinks.clubs());
        Map<String, Object> data = Map.of("clubId", e.clubId(), "era", e.newEra());
        String dedupKey = "CLUB_REVIVED:" + e.clubId() + ":" + e.newEra();
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_REVIVED, e.name() + " is yours",
            "Your revival was approved: you are the owner of era " + e.newEra() + ".", link, data, dedupKey),
            Set.of(e.newOwnerId()));
        Set<UUID> members = new HashSet<>(authorization.activeMemberIds(e.clubId()));
        members.remove(e.newOwnerId());
        members.remove(e.approvedBy());
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_REVIVED, e.name() + " is back",
            "Era " + e.newEra() + " starts, with a new owner.", link, data, dedupKey), members);
    }
}
