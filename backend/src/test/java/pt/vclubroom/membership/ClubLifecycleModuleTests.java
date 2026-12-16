package pt.vclubroom.membership;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.modulith.test.ApplicationModuleTest;
import org.springframework.modulith.test.Scenario;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.domain.ClubRole;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.events.MemberJoined;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;

/** The membership module started on its own (the club module is not): its reaction to ClubApproved (E07-S01-T6). */
@ApplicationModuleTest
@Import(TestcontainersConfiguration.class)
class ClubLifecycleModuleTests {

    @MockitoBean
    pt.vclubroom.realtime.api.RealtimePublisher realtime;     // #1367: membership pushes

    @org.springframework.test.context.bean.override.mockito.MockitoBean
    pt.vclubroom.audit.api.AuditTrail audit;


    @MockitoBean
    ClubCatalog clubCatalog;                   // from module "club": mocked, because the club module is not started

    @MockitoBean
    UserDirectory userDirectory;

    @org.springframework.test.context.bean.override.mockito.MockitoBean
    pt.vclubroom.identity.api.Blocks blocks;              // #1212, from module "identity"               // from module "identity", same reason

    @Autowired
    ClubAuthorization authorization;

    @Autowired
    MembershipRepository memberships;

    @Autowired
    ClubRoleRepository roles;

    private static ClubApproved approved(UUID clubId, UUID founderId) {
        return new ClubApproved(clubId, "chess-" + clubId, "Chess Club", founderId, UUID.randomUUID(), 1, Instant.now());
    }

    @Test
    void theFounderBecomesOwnerWhenTheClubIsApproved(Scenario scenario) {
        UUID clubId = UUID.randomUUID();
        UUID founderId = UUID.randomUUID();

        scenario.publish(approved(clubId, founderId))
            .andWaitForEventOfType(OwnerAdded.class)
            .matching(event -> event.clubId().equals(clubId))
            .toArriveAndVerify(event -> {
                assertThat(event.userId()).isEqualTo(founderId);
                assertThat(event.reason()).isEqualTo("FOUNDER");
                // The event is seen as it's published, inside the listener's transaction: wait for the commit (#1220).
                org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> {
                    assertThat(roles.findByClubIdOrderByPositionAsc(clubId)).extracting(ClubRole::systemRole)
                        .containsExactly(SystemRole.OWNER, SystemRole.MEMBER);
                    assertThat(authorization.isOwner(clubId, founderId)).isTrue();
                    assertThat(authorization.activeMemberIds(clubId)).containsExactly(founderId);
                });
            });
    }

    @Test
    void theFounderJoinsWithTheMemberRoleToo(Scenario scenario) {
        UUID clubId = UUID.randomUUID();

        scenario.publish(approved(clubId, UUID.randomUUID()))
            .andWaitForEventOfType(MemberJoined.class)
            .matching(event -> event.clubId().equals(clubId))
            .toArriveAndVerify(event -> assertThat(event.via()).isEqualTo("FOUNDED"));
    }

    @Test
    void processingTheSameEventTwiceChangesNothing(Scenario scenario) {
        UUID clubId = UUID.randomUUID();
        UUID founderId = UUID.randomUUID();
        ClubApproved event = approved(clubId, founderId);

        scenario.publish(event).andWaitForEventOfType(OwnerAdded.class)
            .matching(added -> added.clubId().equals(clubId)).toArrive();

        // The same event again (#1857: handled in the publisher's transaction, so it's done once publish returns).
        scenario.publish(event)
            .andWaitForStateChange(() -> roles.findHeldRoles(clubId, founderId).size())
            .andVerify(held -> {
                assertThat(roles.findByClubIdOrderByPositionAsc(clubId)).hasSize(2);
                assertThat(memberships.findActiveUserIds(clubId)).containsExactly(founderId);
                assertThat(held).isEqualTo(2);
            });
    }
}
