package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.events.MemberJoined;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;

/** The one place where memberships are created (join, approval, founding, revival, admin rescue). */
@Component
class MembershipAdmission {

    private final MembershipRepository memberships;
    private final ClubRoleRepository roles;
    private final ApplicationEventPublisher events;

    private final ClubBlocks blocks;

    MembershipAdmission(MembershipRepository memberships, ClubRoleRepository roles, ApplicationEventPublisher events,
                        ClubBlocks blocks) {
        this.memberships = memberships;
        this.roles = roles;
        this.events = events;
        this.blocks = blocks;
    }

    /**
     * #1142 (CB-1, CB-2): nobody blocked from the club gets in, whichever way (an approved request, an invite link, a
     * revival, an admin's rescue); only founding a club skips it. The Owner role row is locked first, as Remove and
     * block locks it, so a join and a block never cross.
     */
    Membership admit(UUID clubId, UUID userId, String via, Instant now) {
        if (!"FOUNDED".equals(via)) {
            roles.findSystemRoleForUpdate(clubId, SystemRole.OWNER);
            if (blocks.isBlocked(clubId, userId)) {
                throw new pt.vclubroom.shared.error.ForbiddenException("CLUB_BLOCKED", "You can't join this club.");
            }
        }
        ClubRole memberRole = roles.findSystemRole(clubId, SystemRole.MEMBER)
            .orElseThrow(() -> new IllegalStateException("Club " + clubId + " has no Member role"));
        Membership membership = Membership.start(clubId, userId, memberRole.id(), now);
        memberships.save(membership);
        events.publishEvent(new MemberJoined(clubId, userId, membership.id(), via, now));
        return membership;
    }
}
