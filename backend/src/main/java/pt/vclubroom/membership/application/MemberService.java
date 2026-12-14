package pt.vclubroom.membership.application;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.ClubOwnership;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.events.MemberLeft;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.membership.persistence.OwnershipInvitationRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/** Ending memberships: leaving, and being removed. */
@Service
public class MemberService {

    private final MembershipRepository memberships;
    private final ClubRoleRepository roles;
    private final ClubAuthorization authorization;
    private final ApplicationEventPublisher events;
    private final OwnershipInvitationRepository invitations;
    private final ClubBlocks blocks;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final Clock clock;

    private final pt.vclubroom.membership.persistence.JoinRequestRepository joinRequests;

    public MemberService(MembershipRepository memberships, ClubRoleRepository roles, ClubAuthorization authorization,
                         ApplicationEventPublisher events, OwnershipInvitationRepository invitations, ClubBlocks blocks,
                         pt.vclubroom.audit.api.AuditTrail audit, Clock clock,
                         pt.vclubroom.membership.persistence.JoinRequestRepository joinRequests) {
        this.joinRequests = joinRequests;
        this.invitations = invitations;
        this.blocks = blocks;
        this.audit = audit;
        this.memberships = memberships;
        this.roles = roles;
        this.authorization = authorization;
        this.events = events;
        this.clock = clock;
    }

    /** The membership ends (its history stays). The last owner cannot leave (BR-04): invite a co-owner first. */
    @Transactional
    public void leave(Actor actor, UUID clubId) {
        Optional<ClubRole> owner = roles.findSystemRoleForUpdate(clubId, SystemRole.OWNER);   // lock (BR-04)
        Membership me = memberships.findActive(clubId, actor.userId())
            .orElseThrow(() -> new BusinessRuleException("NOT_A_MEMBER", "You are not a member of this club."));
        owner.filter(role -> me.holds(role.id()))
            .ifPresent(role -> ClubOwnership.ensureAnotherOwnerRemains(memberships.countEnabledActiveWithRole(clubId, role.id())));   // #1253

        Instant now = clock.instant();
        me.leave(now);
        invitations.expireSentBy(clubId, actor.userId(), now);   // #1173: an owner leaving takes back what they sent
        events.publishEvent(new MemberLeft(clubId, actor.userId(), me.id(), "LEFT", actor.userId(), now));
    }

    /** #1079: removing yourself would end as a removal (its notice, no invite links); leaving is the way out. */
    private static void refuseSelf(Actor actor, UUID userId) {
        if (actor.userId().equals(userId)) {
            throw new ForbiddenException("CANNOT_REMOVE_SELF", "You can't remove yourself. To leave, use Leave club in the club's menu.");
        }
    }

    /** A removal that says nothing more; its own transaction, as the call below is to this object, not its proxy. */
    @Transactional
    public void remove(Actor actor, UUID clubId, UUID userId) {
        remove(actor, clubId, userId, null, null, null);
    }

    /**
     * MEMBER_REMOVE ends someone else's membership (their history stays). Owners are never removed this way (BR-05):
     * an admin first takes the ownership away (D-22). The Owner role row is locked, as for every ownership change,
     * so the member cannot become an owner in between. Nor are members who hold a permission you lack (BR-14b).
     * #1519 (CM2-10, CF-2): for moderation (broke the rules, spam: they must ask to come back, with the reason shown to
     * moderators) or plain (asked, stopped coming: they join again per the club's rules); null: not said, read as
     * moderation. A moderation removal needs its reason when it says so. #1185: the reason and the note (free text)
     * are told to the person; a reason is audited.
     */
    @Transactional
    public void remove(Actor actor, UUID clubId, UUID userId, Boolean forModeration, String reason, String note) {
        if (Boolean.TRUE.equals(forModeration) && (reason == null || reason.isBlank())) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");
        }
        checkReasonLength(reason);
        checkNoteLength(note);
        authorization.require(clubId, actor, ClubPermission.MEMBER_REMOVE);   // CLUB_NOT_ACTIVE / PERMISSION_DENIED
        refuseSelf(actor, userId);
        Membership member = memberships.findActive(clubId, userId)
            .orElseThrow(() -> new NotFoundException("MEMBER_NOT_FOUND", "This person is not a member of the club."));
        ensureRemovable(actor, clubId, userId);
        end(actor, clubId, member, forModeration, reason, note, false);
    }

    /**
     * #1142: Remove and block. Removes them if they're a member, and keeps them from joining, asking to join or using an
     * invite link for this club again. Works on someone who isn't a member too (they left, or never joined).
     */
    @Transactional
    public void removeAndBlock(Actor actor, UUID clubId, UUID userId, String reason, String note) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_REMOVE);
        refuseSelf(actor, userId);
        ensureRemovable(actor, clubId, userId);
        // As lifting it (CB-3): blocking again would make the block yours, so it takes the rank of whoever blocked them.
        Optional<ClubBlocks.Block> existing = blocks.find(clubId, userId);
        if (existing.isPresent() && existing.get().blockedBy() != null
            && !MemberRank.covers(authorization, roles, clubId, actor, existing.get().blockedBy())) {
            throw new ForbiddenException("BLOCK_OUTRANKED",
                "Someone with more permissions than you blocked them, so only they or someone above can change it.");
        }
        checkReasonLength(reason);
        checkNoteLength(note);
        Instant now = clock.instant();
        String why = clean(reason);
        String said = clean(note);
        blocks.block(clubId, userId, actor.userId(), now, why, said);
        // CB-1: a request or an ownership invitation still waiting would let them back in: both end here.
        joinRequests.findPending(clubId, userId).ifPresent(request -> {
            request.reject(actor.userId(), now);                                 // the ordinary "was declined", once
            events.publishEvent(new pt.vclubroom.membership.events.JoinRequestDecided(request.id(), clubId, userId, false,
                actor.userId(), now));
        });
        invitations.findPending(clubId, userId).ifPresent(invitation -> invitation.revoke(now));
        audit.record(actor.userId(), "CLUB_MEMBER_BLOCKED", "USER", userId.toString(), null,
            java.util.Map.of("clubId", clubId.toString(), "reason", why == null ? "" : why));
        Optional<Membership> member = memberships.findActive(clubId, userId);
        if (member.isPresent()) {
            end(actor, clubId, member.get(), true, why, said, true);          // a block is a moderation removal
        }
    }

    /**
     * #1142: lifts a block; they may join like anyone again. CB-3: as removing someone, it takes every permission the
     * moderator who blocked them holds now (owners always can); once that moderator has left, MEMBER_REMOVE is enough.
     */
    @Transactional
    public void unblock(Actor actor, UUID clubId, UUID userId) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_REMOVE);
        ClubBlocks.Block block = blocks.find(clubId, userId)
            .orElseThrow(() -> new NotFoundException("NOT_BLOCKED", "They aren't blocked from this club."));
        roles.findSystemRoleForUpdate(clubId, SystemRole.OWNER);                 // as blocking: one at a time
        if (block.blockedBy() != null && !MemberRank.covers(authorization, roles, clubId, actor, block.blockedBy())) {
            throw new ForbiddenException("BLOCK_OUTRANKED",
                "Someone with more permissions than you blocked them, so only they or someone above can lift it.");
        }
        blocks.unblock(clubId, userId);
        audit.record(actor.userId(), "CLUB_MEMBER_UNBLOCKED", "USER", userId.toString(), null,
            java.util.Map.of("clubId", clubId.toString()));
    }

    /** Never an owner (BR-05), nor someone holding a permission you lack (BR-14b). The Owner role row is locked. */
    private void ensureRemovable(Actor actor, UUID clubId, UUID userId) {
        Optional<ClubRole> owner = roles.findSystemRoleForUpdate(clubId, SystemRole.OWNER);
        boolean isOwner = owner.map(role -> memberships.findActive(clubId, userId).map(m -> m.holds(role.id())).orElse(false))
            .orElse(false);
        if (isOwner) {
            throw new ForbiddenException("CANNOT_REMOVE_OWNER", "Owners cannot be removed. An admin can take their ownership away first.");
        }
        authorization.ensureNotAbove(clubId, actor, userId);                            // BR-14b, U-299 A
    }

    /** #1519 (CF-2): one column for a removal's reason, for removals and blocks alike. */
    private static void checkReasonLength(String reason) {
        if (reason != null && reason.strip().length() > 200) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("REASON_TOO_LONG", "Use 200 characters or fewer for the reason.");
        }
    }

    private void end(Actor actor, UUID clubId, Membership member, Boolean forModeration, String reason, String note,
                     boolean blocked) {
        Instant now = clock.instant();
        member.remove(actor.userId(), forModeration, reason, now);
        String why = member.endReason();                                   // stripped; none for a plain removal
        if (why != null && !blocked) {
            audit.record(actor.userId(), "CLUB_MEMBER_REMOVED", "USER", member.userId().toString(), null,
                java.util.Map.of("clubId", clubId.toString(), "reason", why));
        }
        events.publishEvent(new MemberLeft(clubId, member.userId(), member.id(), "REMOVED", actor.userId(), now, why,
            member.removedForModeration()));
        events.publishEvent(new pt.vclubroom.membership.events.MemberRemoved(clubId, member.userId(), why,
            clean(note), blocked, now));
    }

    /** Free text as given: stripped, blank is none. Lengths are checked before (checkReasonLength, checkNoteLength). */
    private static String clean(String text) {
        return text == null || text.isBlank() ? null : text.strip();
    }

    /** #1185: the note to the person, at most 1,000 characters; refused, never cut short. */
    private static void checkNoteLength(String note) {
        if (note != null && note.strip().length() > 1000) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("NOTE_TOO_LONG", "Keep the note to 1,000 characters.");
        }
    }
}
