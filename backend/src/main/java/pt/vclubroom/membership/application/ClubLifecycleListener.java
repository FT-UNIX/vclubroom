package pt.vclubroom.membership.application;

import java.time.Clock;
import java.time.Instant;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.club.events.ClubProfileUpdated;
import pt.vclubroom.club.events.ClubRevived;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.events.JoinRequestDecided;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.events.OwnerRemoved;
import pt.vclubroom.membership.events.PendingClosedByArchive;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.JoinRequestRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.membership.persistence.OwnershipInvitationRepository;

/**
 * Reacts to the club lifecycle. Each handler is IDEMPOTENT. The founder's ownership is made inside the approval's own
 * transaction (#1857), so whoever is told the club is approved finds its owner in place; the others run
 * asynchronously after the club transaction committed, in their own transaction (events are delivered at least once).
 */
@Component
class ClubLifecycleListener {

    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(ClubLifecycleListener.class);

    private final ClubRoleRepository roles;
    private final MembershipRepository memberships;
    private final JoinRequestRepository joinRequests;
    private final OwnershipInvitationRepository invitations;
    private final pt.vclubroom.membership.persistence.InviteLinkRepository inviteLinks;
    private final MembershipAdmission admission;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final pt.vclubroom.club.api.ClubCatalog clubs;

    private final ClubBlocks blocks;

    ClubLifecycleListener(ClubRoleRepository roles, MembershipRepository memberships, JoinRequestRepository joinRequests,
                          OwnershipInvitationRepository invitations, MembershipAdmission admission,
                          ApplicationEventPublisher events, Clock clock, ClubBlocks blocks,
                          pt.vclubroom.membership.persistence.InviteLinkRepository inviteLinks,
                          pt.vclubroom.club.api.ClubCatalog clubs) {
        this.blocks = blocks;
        this.clubs = clubs;
        this.inviteLinks = inviteLinks;
        this.roles = roles;
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.invitations = invitations;
        this.admission = admission;
        this.events = events;
        this.clock = clock;
    }

    /**
     * #1857: in the approval's transaction, not after it. Asynchronously, the approval answered before the founder was
     * an owner, and an owner's first request right after (an invite link) was refused for a moment.
     */
    @org.springframework.context.event.EventListener
    @org.springframework.transaction.annotation.Transactional(
        propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    void on(ClubApproved event) {
        Instant now = clock.instant();
        ClubRole owner = roles.findSystemRole(event.clubId(), SystemRole.OWNER)
            .orElseGet(() -> roles.save(ClubRole.systemOwner(event.clubId(), now)));
        roles.findSystemRole(event.clubId(), SystemRole.MEMBER)
            .orElseGet(() -> roles.save(ClubRole.systemMember(event.clubId(), now)));

        if (memberships.existsActive(event.clubId(), event.founderId())) {
            return;                                                        // already processed (idempotency)
        }
        Membership founder = admission.admit(event.clubId(), event.founderId(), "FOUNDED", now);
        founder.grantRole(owner.id());
        events.publishEvent(new OwnerAdded(event.clubId(), event.founderId(), "FOUNDER", event.approvedBy(), now));
    }

    /**
     * R-10: nobody can join or take over an archived club, so what was waiting is closed, and its invite links stop
     * working (#1206, R6D-2); the people waiting are told (R6D-7). Bulk and idempotent.
     */
    @ApplicationModuleListener
    void on(ClubArchived event) {
        // #1206: a late delivery (the club restored meanwhile) closes nothing, and never what came after the archival.
        if (clubs.findById(event.clubId()).map(c -> c.status() != ClubStatus.ARCHIVED).orElse(true)) {
            return;
        }
        Instant now = clock.instant();
        Instant before = event.occurredAt();
        var requesters = joinRequests.pendingRequesters(event.clubId(), before);
        var invitees = invitations.pendingInvitees(event.clubId(), before);
        joinRequests.cancelAllPending(event.clubId(), before, now);
        invitations.expireAllPending(event.clubId(), before, now);
        inviteLinks.revokeAll(event.clubId(), before, now);
        if (!requesters.isEmpty() || !invitees.isEmpty()) {
            events.publishEvent(new PendingClosedByArchive(event.clubId(), event.name(), requesters, invitees, now));
        }
    }

    /**
     * R-05: the requester becomes the owner (joining first if needed), and the previous owners stay as members, with
     * their history. A second delivery finds the requester already the only owner and changes nothing.
     */
    @ApplicationModuleListener
    void on(ClubRevived event) {
        Instant now = clock.instant();
        ClubRole owner = roles.findSystemRoleForUpdate(event.clubId(), SystemRole.OWNER)
            .orElseThrow(() -> new IllegalStateException("Owner role missing for " + event.clubId()));
        // #1142: approving refuses a blocked requester, but a block can land between the approval and this. Then the
        // club stays with the owners it had (none: admins' Find an owner), never half handed over, and nothing retries.
        if (blocks.isBlocked(event.clubId(), event.newOwnerId())) {
            log.warn("Club {} was revived for someone blocked from it since: its owners are unchanged", event.clubId());
            return;
        }

        memberships.findActiveWithRole(event.clubId(), owner.id()).stream()
            .filter(m -> !m.userId().equals(event.newOwnerId()))
            .forEach(m -> {
                m.revokeRole(owner.id());
                events.publishEvent(new OwnerRemoved(event.clubId(), m.userId(), "REVIVAL", event.approvedBy(), now));
            });

        Membership requester = memberships.findActive(event.clubId(), event.newOwnerId())
            .orElseGet(() -> admission.admit(event.clubId(), event.newOwnerId(), "REVIVAL", now));
        if (!requester.holds(owner.id())) {
            requester.grantRole(owner.id());
            events.publishEvent(new OwnerAdded(event.clubId(), event.newOwnerId(), "REVIVAL", event.approvedBy(), now));
        }
    }

    /** A club switched to OPEN: everyone waiting is in (a second delivery finds no pending request left). */
    @ApplicationModuleListener
    void on(ClubProfileUpdated event) {
        if (event.status() != ClubStatus.ACTIVE || event.joinPolicy() != JoinPolicy.OPEN) {
            return;
        }
        Instant now = clock.instant();
        joinRequests.findAllPending(event.clubId()).forEach(request -> {
            if (blocks.isBlocked(event.clubId(), request.userId())) {      // CB-1: blocked, so not let in
                request.reject(null, now);
                events.publishEvent(new JoinRequestDecided(request.id(), event.clubId(), request.userId(), false, null, now));
                return;
            }
            request.approve(null, now);                                    // system decision
            if (!memberships.existsActive(event.clubId(), request.userId())) {
                admission.admit(event.clubId(), request.userId(), "APPROVED_REQUEST", now);
            }
            events.publishEvent(new JoinRequestDecided(request.id(), event.clubId(), request.userId(), true, null, now));
        });
    }
}
