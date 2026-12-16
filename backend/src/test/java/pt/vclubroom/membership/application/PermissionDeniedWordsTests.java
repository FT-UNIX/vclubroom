package pt.vclubroom.membership.application;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import pt.vclubroom.membership.api.ClubPermission;

/** #1768: PERMISSION_DENIED names the permission as the role editor does, in the club, with the code in a field. */
class PermissionDeniedWordsTests {

    @Test
    void theDetailSaysWhichPermissionInTheEditorsWords() {
        var denied = PermissionCatalog.denied(ClubPermission.MEMBER_APPROVE, "Robot Lab");
        assertThat(denied.code()).isEqualTo("PERMISSION_DENIED");
        assertThat(denied.getMessage()).isEqualTo("You need the “Approve members” permission in Robot Lab for this.");
        assertThat(denied.details()).containsExactlyEntriesOf(java.util.Map.of("permission", "MEMBER_APPROVE"));
        for (ClubPermission p : ClubPermission.values()) {
            assertThat(PermissionCatalog.denied(p, "Robot Lab").getMessage())
                .doesNotContain(p.name());                                                  // every one has words
        }
    }
}
