package pt.vclubroom.notification.application;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.events.JoinRequestDecided;
import pt.vclubroom.membership.events.JoinRequested;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.events.OwnerRemoved;
import pt.vclubroom.membership.events.OwnershipInvitationSent;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Joining and ownership. Approvers hear about requests, requesters about decisions, invitees about invitations.
 * Ownership changes tell the person concerned, never the one who did it.
 */
@Component
class MembershipNotificationListener {

    private final ClubAuthorization authorization;
    private final ClubCatalog clubs;
    private final UserDirectory users;
    private final NotificationDispatcher dispatcher;

    MembershipNotificationListener(ClubAuthorization authorization, ClubCatalog clubs, UserDirectory users,
                                   NotificationDispatcher dispatcher) {
        this.authorization = authorization;
        this.clubs = clubs;
        this.users = users;
        this.dispatcher = dispatcher;
    }

    @ApplicationModuleListener
    void on(JoinRequested e) {
        ClubSnapshot club = clubs.require(e.clubId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.JOIN_REQUEST_RECEIVED,
            name(e.userId()) + " wants to join " + club.name(), null, AppLinks.clubJoinRequest(club.slug(), e.requestId()),   // #1070
            // #1519: one notice per club, person and day: asking, cancelling and asking again doesn't ring every approver again
            Map.of("clubId", e.clubId()), "JOIN_REQUEST_RECEIVED:" + e.clubId() + ":" + e.userId() + ":"
                + java.time.LocalDate.ofInstant(e.occurredAt(), java.time.ZoneId.of("Europe/Lisbon"))),
            authorization.holdersOf(e.clubId(), ClubPermission.MEMBER_APPROVE));
    }

    @ApplicationModuleListener
    void on(JoinRequestDecided e) {
        ClubSnapshot club = clubs.require(e.clubId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.JOIN_REQUEST_DECIDED,
            e.approved() ? "You are now a member of " + club.name() : "Your request to join " + club.name() + " was declined",
            null, e.approved() ? AppLinks.club(club.slug()) : AppLinks.clubPublicPage(club.slug()),
            Map.of("clubId", e.clubId()), "JOIN_REQUEST_DECIDED:" + e.requestId()), Set.of(e.userId()));
    }

    @ApplicationModuleListener
    void on(OwnershipInvitationSent e) {
        ClubSnapshot club = clubs.require(e.clubId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.OWNERSHIP_INVITATION_RECEIVED,
            name(e.invitedBy()) + " invites you to become an owner of " + club.name(),
            e.transfer() ? "They step down when you accept. Answer in the banner at the top of the page."
                         : "Answer in the banner at the top of the page.",
            AppLinks.club(club.slug()), Map.of("clubId", e.clubId()), "OWNERSHIP_INVITATION_RECEIVED:" + e.invitationId()),
            Set.of(e.inviteeId()));
    }

    /**
     * The founder's ownership is the approval itself, and the reviver's is the revival (CLUB_REVIVED). An accepted
     * invitation tells the inviter; others the new owner.
     */
    @ApplicationModuleListener
    void on(OwnerAdded e) {
        if ("FOUNDER".equals(e.reason()) || "REVIVAL".equals(e.reason())) {
            return;
        }
        ClubSnapshot club = clubs.require(e.clubId());
        boolean accepted = "INVITATION".equals(e.reason());
        UUID recipient = accepted ? e.by() : e.userId();
        if (recipient == null) {
            return;
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.OWNERSHIP_CHANGED,
            accepted ? name(e.userId()) + " is now an owner of " + club.name() : "You are now an owner of " + club.name(),
            null, AppLinks.clubOwnership(club.slug()), Map.of("clubId", e.clubId()),                  // #1070 (UXM-138)
            "OWNER_ADDED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt()), Set.of(recipient));
    }

    @ApplicationModuleListener
    void on(OwnerRemoved e) {
        ClubSnapshot club = clubs.require(e.clubId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.OWNERSHIP_CHANGED,
            "You are no longer an owner of " + club.name(), null, AppLinks.club(club.slug()), Map.of("clubId", e.clubId()),
            "OWNER_REMOVED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt()), Set.of(e.userId()));
    }

    /**
     * #1070 (LM-4, notifications-cold.md:128): roles given or taken, by their names as the club spells them, one notice
     * per save: "You now have the Moderator and Event lead roles in Robot Lab" (what was given comes first; "Carol Silva changed
     * your roles.", or "Your roles were changed." once their account is gone, covers the rest), or "You no longer have the Moderator role in Robot Lab". Not for your own change.
     */
    @ApplicationModuleListener
    void on(pt.vclubroom.membership.events.MemberRolesChanged e) {
        if ((e.gained().isEmpty() && e.lost().isEmpty()) || e.userId().equals(e.by())) {
            return;
        }
        ClubSnapshot club = clubs.require(e.clubId());
        String title = e.gained().isEmpty()
            ? "You no longer have " + roles(e.lost()) + " in " + club.name()
            : "You now have " + roles(e.gained()) + " in " + club.name();
        // the people rule (display name, else @login); an account that's gone isn't named at all
        String body = users.findById(e.by())
            .map(u -> (u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : "@" + u.login()) + " changed your roles.")
            .orElse("Your roles were changed.");
        dispatcher.dispatch(new NotificationDraft(NotificationType.CLUB_ROLES_CHANGED, title, body,
            AppLinks.club(club.slug()), Map.of("clubId", e.clubId()),
            "CLUB_ROLES_CHANGED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt().toEpochMilli()), Set.of(e.userId()));
    }

    /** The design lead: "the Moderator role", "the Moderator and Event lead roles", "the A, B and C roles", as the club wrote them. */
    static String roles(java.util.List<String> names) {
        if (names.size() == 1) {
            return "the " + names.getFirst() + " role";
        }
        return "the " + String.join(", ", names.subList(0, names.size() - 1)) + " and " + names.getLast() + " roles";
    }

    private String name(UUID userId) {
        return users.findById(userId).map(UserSummary::displayName).orElse("Someone");
    }
}
