package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/** #1399 (DE-1): the notice names what stopped, and leaves out what didn't. */
class AccessRemovedTextTests {

    private static final String END = " If this wasn't you, change your password and tell us.";

    @Test
    void itCountsTokensAndNamesOneAppOrCountsSeveral() {
        assertThat(IdentityNotificationListener.accessRemovedBody("RESET", 2, List.of(), false)).isEqualTo(
            "You reset your password, so we removed 2 personal tokens. Make new tokens in Settings › Developer." + END);
        assertThat(IdentityNotificationListener.accessRemovedBody("RESTORED", 0, List.of("Robot Planner"), false)).isEqualTo(
            "An admin restored your account, so we removed Robot Planner's access. Apps will ask you to allow them again the next "
                + "time you use them." + END);
        assertThat(IdentityNotificationListener.accessRemovedBody("CHANGED", 1, List.of("A", "B", "C"), false)).isEqualTo(
            "You changed your password, so we removed 1 personal token and 3 apps' access. Make new tokens in Settings › Developer. "
                + "Apps will ask you to allow them again the next time you use them." + END);
    }

    /** #1399: after a password change, the line says what still works: one thing "works", more "work". */
    @Test
    void theKeptLineNamesWhatStillWorks() {
        assertThat(IdentityNotificationListener.keptLine(false, false, true))
            .isEqualTo(" Your calendar link still works. To stop it, get a new link in Settings › Calendar.");
        assertThat(IdentityNotificationListener.keptLine(true, true, true)).isEqualTo(" Your personal tokens, connected apps and calendar "
            + "link still work. Check them in Settings › Developer, Settings › Connected apps and Settings › Calendar.");
        assertThat(IdentityNotificationListener.keptLine(true, false, true)).isEqualTo(
            " Your personal tokens and calendar link still work. Check them in Settings › Developer and Settings › Calendar.");
        assertThat(IdentityNotificationListener.keptLine(false, true, false)).as("apps live in Connected apps")
            .isEqualTo(" Your connected apps still work. Check them in Settings › Connected apps.");
        assertThat(IdentityNotificationListener.keptLine(true, false, false))
            .isEqualTo(" Your personal tokens still work. Check them in Settings › Developer.");
        assertThat(IdentityNotificationListener.keptLine(false, false, false)).as("nothing kept: no line").isEmpty();
    }

    /** DE-1 (design lead): an admin's temporary password has its own opener. */
    @Test
    void anAdminsResetSaysSo() {
        assertThat(IdentityNotificationListener.accessRemovedBody("ADMIN_RESET", 1, List.of(), false)).isEqualTo(
            "A Clubroom admin reset your password, so we removed 1 personal token. Make new tokens in Settings › Developer." + END);
    }

    /** #1399: the calendar link comes last in the list, and says what to do about it. */
    @Test
    void theCalendarLinkComesLast() {
        assertThat(IdentityNotificationListener.accessRemovedBody("RESET", 0, List.of(), true)).isEqualTo(
            "You reset your password, so we removed your calendar link. Get a new calendar link in Settings › Calendar." + END);
        assertThat(IdentityNotificationListener.accessRemovedBody("RESTORED", 2, List.of("Bot"), true)).isEqualTo(
            "An admin restored your account, so we removed 2 personal tokens, Bot's access and your calendar link. Make new tokens "
                + "in Settings › Developer. Apps will ask you to allow them again the next time you use them. Get a new calendar link "
                + "in Settings › Calendar." + END);
    }
}
