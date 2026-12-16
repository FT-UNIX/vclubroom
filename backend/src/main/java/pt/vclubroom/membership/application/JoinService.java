package pt.vclubroom.membership.application;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.membership.domain.JoinRequestStatus;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.JoinRequest;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.events.JoinRequestDecided;
import pt.vclubroom.membership.events.JoinRequested;
import pt.vclubroom.membership.persistence.JoinRequestRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/** Joining (D-10): OPEN clubs admit at once, APPROVAL clubs (the default) get a request that MEMBER_APPROVE decides. */
@Service
public class JoinService {

    private final ClubCatalog clubs;
    private final ClubBlocks blocks;
    private final MembershipRepository memberships;
    private final JoinRequestRepository joinRequests;
    private final MembershipAdmission admission;
    private final ClubAuthorization authorization;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final pt.vclubroom.identity.api.UserDirectory users;

    public JoinService(ClubCatalog clubs, MembershipRepository memberships, JoinRequestRepository joinRequests,
                       MembershipAdmission admission, ClubAuthorization authorization,
                       ApplicationEventPublisher events, Clock clock, ClubBlocks blocks,
                       pt.vclubroom.identity.api.UserDirectory users) {
        this.users = users;
        this.clubs = clubs;
        this.blocks = blocks;
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.admission = admission;
        this.authorization = authorization;
        this.events = events;
        this.clock = clock;
    }

    /** #1519: how long after a rejection someone may ask the same club again. */
    static final java.time.Duration REJECTION_COOLDOWN = java.time.Duration.ofDays(7);
    private static final java.time.format.DateTimeFormatter ASK_AGAIN = java.time.format.DateTimeFormatter
        .ofPattern("EEE d MMM", java.util.Locale.ENGLISH).withZone(java.time.ZoneId.of("Europe/Lisbon"));

    @Transactional
    public JoinOutcome join(Actor actor, UUID clubId, String message) {
        ClubSnapshot club = clubs.require(clubId);
        if (!club.isActive()) {
            throw new BusinessRuleException("CLUB_NOT_ACTIVE", club.status().notTakingMembers());
        }
        if (memberships.existsActive(clubId, actor.userId())) {
            throw new ConflictException("ALREADY_MEMBER", "You are already a member of this club.");
        }
        if (blocks.isBlocked(clubId, actor.userId())) {                          // #1142 (AM-8): joining or asking
            throw new ForbiddenException("CLUB_BLOCKED", "You can't join " + club.name() + ".");
        }
        Instant now = clock.instant();

        // BR-08; #1519: someone removed from an OPEN club asks, like anyone in an APPROVAL club
        if (club.joinPolicy() == JoinPolicy.OPEN && !memberships.removedLast(clubId, actor.userId())) {
            Membership membership = admission.admit(clubId, actor.userId(), "OPEN_JOIN", now);
            return JoinOutcome.joined(membership.id());
        }
        if (users.isGuest(actor.userId())) {                                    // #1194 (U-191 A, FD-13): open clubs and invite links work
            throw new ForbiddenException("GUEST_CANNOT_ASK_TO_JOIN", "Guests can join open clubs, or a club that sends them an invite link.");
        }
        if (joinRequests.existsPending(clubId, actor.userId())) {               // BR-07
            throw new ConflictException("JOIN_ALREADY_REQUESTED", "Your request is waiting for approval.");
        }
        joinRequests.findFirstByClubIdAndUserIdOrderByCreatedAtDesc(clubId, actor.userId())      // #1519: 7 days after a no
            .filter(r -> r.status() == JoinRequestStatus.REJECTED && r.decidedAt() != null)
            .map(r -> r.decidedAt().plus(REJECTION_COOLDOWN))
            .filter(again -> again.isAfter(now))
            .ifPresent(again -> {
                throw new ConflictException("JOIN_REQUEST_TOO_SOON", club.name() + " didn't accept your last request. You can ask again on "
                    + ASK_AGAIN.format(again) + ".");
            });
        JoinRequest request = JoinRequest.submit(clubId, actor.userId(), message, now);
        joinRequests.save(request);
        events.publishEvent(new JoinRequested(request.id(), clubId, actor.userId(), now));
        return JoinOutcome.requested(request.id());
    }

    @Transactional
    public void approve(Actor actor, UUID clubId, UUID requestId) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_APPROVE);
        JoinRequest request = load(clubId, requestId);
        if (blocks.isBlocked(clubId, request.userId())) {                       // CB-1: the moderator's words
            throw new pt.vclubroom.shared.error.ForbiddenException("CLUB_BLOCKED", "They're blocked from this club. Unblock them first.");
        }
        Instant now = clock.instant();
        request.approve(actor.userId(), now);                                    // JOIN_REQUEST_NOT_PENDING if decided
        if (!memberships.existsActive(clubId, request.userId())) {
            admission.admit(clubId, request.userId(), "APPROVED_REQUEST", now);
        }
        events.publishEvent(new JoinRequestDecided(request.id(), clubId, request.userId(), true, actor.userId(), now));
    }

    @Transactional
    public void reject(Actor actor, UUID clubId, UUID requestId) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_APPROVE);
        JoinRequest request = load(clubId, requestId);
        Instant now = clock.instant();
        request.reject(actor.userId(), now);
        events.publishEvent(new JoinRequestDecided(request.id(), clubId, request.userId(), false, actor.userId(), now));
    }

    /** The requester changed their mind. Not a decision, so nobody is notified. */
    @Transactional
    public void cancelMine(Actor actor, UUID clubId) {
        JoinRequest request = joinRequests.findPending(clubId, actor.userId())
            .orElseThrow(() -> new NotFoundException("JOIN_REQUEST_NOT_FOUND", "You have no pending request for this club."));
        request.cancel(clock.instant());
    }

    /** A request ID from another club is "not found", like a missing one. */
    private JoinRequest load(UUID clubId, UUID requestId) {
        return joinRequests.findById(requestId)
            .filter(r -> r.clubId().equals(clubId))
            .orElseThrow(() -> new NotFoundException("JOIN_REQUEST_NOT_FOUND", "This join request isn't available."));
    }
}
