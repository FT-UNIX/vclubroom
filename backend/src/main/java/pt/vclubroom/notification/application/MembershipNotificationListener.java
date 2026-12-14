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
            name(e.userId()) + " wants to join " + club.name(), null, AppLinks.clubJoinRequests(club.slug()),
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

    /** HO-5 (NT-1): "Ana invited you to co-own Robot Lab", or to take it over. */
    @ApplicationModuleListener
    void on(OwnershipInvitationSent e) {
        ClubSnapshot club = clubs.require(e.clubId());
        String who = name(e.invitedBy());
        String title = e.transfer() ? who + " invited you to take over " + club.name() : who + " invited you to co-own " + club.name();
        String body = e.transfer() ? "If you accept, you'll be its owner and " + who + " steps down. Answer within 7 days."
                                   : "Answer within 7 days.";
        dispatcher.dispatch(new NotificationDraft(NotificationType.OWNERSHIP_INVITATION_RECEIVED, title, body,
            AppLinks.club(club.slug()), Map.of("clubId", e.clubId()), "OWNERSHIP_INVITATION_RECEIVED:" + e.invitationId()),
            Set.of(e.inviteeId()));
    }

    /**
     * HO-5 (NT-1). The founder's ownership is the approval itself, and the reviver's is the revival (CLUB_REVIVED).
     * Whoever accepted hears nothing (they just did it); the inviter hears they run it together, or that they handed
     * it over; an admin's choice is told to the new owner, with its reason; every other owner hears who joined them.
     */
    @ApplicationModuleListener
    void on(OwnerAdded e) {
        if ("FOUNDER".equals(e.reason()) || "REVIVAL".equals(e.reason())) {
            return;
        }
        ClubSnapshot club = clubs.require(e.clubId());
        String key = "OWNER_ADDED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt();
        java.util.List<UUID> owners = authorization.ownersOf(e.clubId());
        String joined = name(e.userId()) + " is now an owner of " + club.name();
        boolean accepted = "INVITATION".equals(e.reason());
        if (accepted && e.by() != null) {
            String title = e.transfer() ? "You handed " + club.name() + " over" : joined;
            String body = e.transfer() ? ownItNow(owners.stream().map(this::name).toList()) : "You can run it together now.";
            notice(NotificationType.OWNERSHIP_CHANGED, title, body, club, key, Set.of(e.by()));
        } else if (!accepted) {
            notice(NotificationType.OWNERSHIP_CHANGED, "You're now an owner of " + club.name(),
                "A Clubroom admin made you an owner. Reason: “" + e.note() + "”.", club, key, Set.of(e.userId()));
        }
        Set<UUID> others = new java.util.HashSet<>(owners);
        others.remove(e.userId());
        if (accepted && e.by() != null) {
            others.remove(e.by());
        }
        if (!others.isEmpty()) {
            notice(NotificationType.OWNERSHIP_CHANGED, joined, null, club, key, others);
        }
    }

    /**
     * HO-5 (NT-1): an admin's removal says so, with its reason. NT-3: a revival's former owners hear the revival's notice
     * only (CLUB_REVIVED), never a second one.
     */
    @ApplicationModuleListener
    void on(OwnerRemoved e) {
        if (!"ADMIN".equals(e.reason())) {
            return;
        }
        ClubSnapshot club = clubs.require(e.clubId());
        String body = e.note() == null ? null
            : "A Clubroom admin removed you as an owner of " + club.name() + ". Reason: “" + e.note() + "”.";
        notice(NotificationType.OWNERSHIP_CHANGED, "You're no longer an owner of " + club.name(), body, club,
            "OWNER_REMOVED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt(), Set.of(e.userId()));
    }

    /** "Marta owns it now." / "Marta and Rui own it now." / "Marta, Rui and Bea own it now." */
    static String ownItNow(java.util.List<String> names) {
        if (names.isEmpty()) {
            return "Nobody owns it now.";
        }
        if (names.size() == 1) {
            return names.get(0) + " owns it now.";
        }
        return String.join(", ", names.subList(0, names.size() - 1)) + " and " + names.get(names.size() - 1) + " own it now.";
    }

    private void notice(NotificationType type, String title, String body, ClubSnapshot club, String key, Set<UUID> to) {
        dispatcher.dispatch(new NotificationDraft(type, title, body, AppLinks.club(club.slug()), Map.of("clubId", club.id()), key), to);
    }

    private String name(UUID userId) {
        return users.findById(userId).map(UserSummary::displayName).orElse("Someone");
    }
}
