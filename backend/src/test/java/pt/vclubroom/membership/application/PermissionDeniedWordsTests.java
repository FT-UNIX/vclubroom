package pt.vclubroom.membership.application;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import pt.vclubroom.membership.api.ClubPermission;

/** #1718: PERMISSION_DENIED names the permission as the role editor does, then its code. */
class PermissionDeniedWordsTests {

    @Test
    void theDetailSaysWhichPermissionInTheEditorsWords() {
        assertThat(PermissionCatalog.denied(ClubPermission.MEMBER_APPROVE))
            .isEqualTo("You need the club's Approve members permission (MEMBER_APPROVE).");
        assertThat(PermissionCatalog.denied(ClubPermission.SPACE_MANAGE))
            .isEqualTo("You need the club's Manage spaces permission (SPACE_MANAGE).");
        for (ClubPermission p : ClubPermission.values()) {
            assertThat(PermissionCatalog.denied(p)).doesNotStartWith("You need the club's " + p.name());   // every one has words
        }
    }
}
