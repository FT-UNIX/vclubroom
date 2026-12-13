package pt.vclubroom.membership.application;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import pt.vclubroom.membership.domain.InvitationStatus;
import pt.vclubroom.membership.domain.OwnershipInvitation;
import pt.vclubroom.membership.events.MemberLeft;
import pt.vclubroom.membership.events.MemberRolesChanged;
import pt.vclubroom.membership.events.RolePermissionsChanged;
import pt.vclubroom.membership.persistence.OwnershipInvitationRepository;
import pt.vclubroom.realtime.api.RealtimePublisher;

/** #1367 (R2C-7, R2C-15): who's told that their membership changed, and leaving withdraws an ownership invitation. */
class MembershipChangePushesTests {

    private final RealtimePublisher realtime = mock(RealtimePublisher.class);
    private final OwnershipInvitationRepository invitations = mock(OwnershipInvitationRepository.class);
    private final Instant now = Instant.parse("2026-12-13T12:00:00Z");
    private final MembershipChangePushes pushes = new MembershipChangePushes(realtime, invitations, Clock.fixed(now, ZoneOffset.UTC));
    private final UUID club = UUID.randomUUID();
    private final UUID ada = UUID.randomUUID();
    private final UUID bob = UUID.randomUUID();

    @Test
    void eachPersonWhosePowersChangedIsTold() {
        pushes.on(new MemberRolesChanged(club, ada, Set.of(), bob, now));
        pushes.on(new RolePermissionsChanged(club, UUID.randomUUID(), Set.of(ada, bob), bob, now));
        verify(realtime, org.mockito.Mockito.times(2)).toUser(ada, "/queue/membership", "membership.changed", Map.of("clubId", club));
        verify(realtime).toUser(bob, "/queue/membership", "membership.changed", Map.of("clubId", club));
    }

    @Test
    void leavingWithdrawsTheirOwnershipInvitationAndTellsThem() {
        OwnershipInvitation invitation = OwnershipInvitation.send(club, ada, bob, false, now.minusSeconds(60));
        when(invitations.findPending(club, ada)).thenReturn(Optional.of(invitation));
        when(invitations.save(any())).thenAnswer(a -> a.getArgument(0));

        pushes.on(new MemberLeft(club, ada, UUID.randomUUID(), "LEFT", ada, now));

        org.assertj.core.api.Assertions.assertThat(invitation.status()).isEqualTo(InvitationStatus.REVOKED);
        verify(invitations).save(invitation);
        verify(realtime).toUser(ada, "/queue/membership", "membership.changed", Map.of("clubId", club));
    }
}
