package pt.vclubroom.membership.application;

import java.time.Clock;
import java.util.Map;
import java.util.UUID;

import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;

import pt.vclubroom.membership.events.MemberLeft;
import pt.vclubroom.membership.events.MemberRolesChanged;
import pt.vclubroom.membership.events.RolePermissionsChanged;
import pt.vclubroom.membership.persistence.OwnershipInvitationRepository;
import pt.vclubroom.realtime.api.RealtimePublisher;

/**
 * #1367 (R2C-7): what someone may do in a club changed, so their open screens refetch it at once instead of keeping
 * buttons for 30 s: "membership.changed" with {clubId} on /user/queue/membership. R2C-15: leaving withdraws an
 * ownership invitation still waiting for them.
 */
@Component
class MembershipChangePushes {

    static final String QUEUE = "/queue/membership";
    static final String TYPE = "membership.changed";

    private final RealtimePublisher realtime;
    private final OwnershipInvitationRepository invitations;
    private final Clock clock;

    MembershipChangePushes(RealtimePublisher realtime, OwnershipInvitationRepository invitations, Clock clock) {
        this.realtime = realtime;
        this.invitations = invitations;
        this.clock = clock;
    }

    private void tell(UUID userId, UUID clubId) {
        realtime.toUser(userId, QUEUE, TYPE, Map.of("clubId", clubId));
    }

    @ApplicationModuleListener
    void on(MemberRolesChanged e) {
        tell(e.userId(), e.clubId());
    }

    @ApplicationModuleListener
    void on(RolePermissionsChanged e) {
        e.holderIds().forEach(id -> tell(id, e.clubId()));
    }

    @ApplicationModuleListener
    void on(MemberLeft e) {
        invitations.findPending(e.clubId(), e.userId()).ifPresent(i -> {
            i.revoke(clock.instant());
            invitations.save(i);
        });
        tell(e.userId(), e.clubId());
    }
}
