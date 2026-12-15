package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/** #1070 (LM-4): the design lead's words for roles given or taken, no article, the names as the club wrote them. */
class RoleWordsTests {

    @Test
    void oneTwoAndThreeRoles() {
        assertThat(MembershipNotificationListener.roles(List.of("Moderator"))).isEqualTo("the Moderator role");
        assertThat(MembershipNotificationListener.roles(List.of("Moderator", "Event lead")))
            .isEqualTo("the Moderator and Event lead roles");
        assertThat(MembershipNotificationListener.roles(List.of("Uber driver", "Hour lead", "Treasurer")))
            .isEqualTo("the Uber driver, Hour lead and Treasurer roles");
    }
}
