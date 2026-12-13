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
        String remove = " Remove them in Settings › Developer if you need to.";
        String calendar = ", and get a new calendar link in Settings › Calendar.";
        assertThat(IdentityNotificationListener.keptLine(false, false, true))
            .isEqualTo(" Your calendar link still works. To stop it, get a new link in Settings › Calendar.");
        assertThat(IdentityNotificationListener.keptLine(true, true, true))
            .isEqualTo(" Your tokens, apps and calendar link still work. You can remove tokens and apps in Settings › Developer" + calendar);
        assertThat(IdentityNotificationListener.keptLine(true, false, true))
            .isEqualTo(" Your tokens and calendar link still work. You can remove tokens in Settings › Developer" + calendar);
        assertThat(IdentityNotificationListener.keptLine(false, true, true))
            .isEqualTo(" Your apps and calendar link still work. You can remove apps in Settings › Developer" + calendar);
        assertThat(IdentityNotificationListener.keptLine(true, false, false)).as("without a link, as before")
            .isEqualTo(" Your tokens and apps still work." + remove);
        assertThat(IdentityNotificationListener.keptLine(false, true, false)).isEqualTo(" Your tokens and apps still work." + remove);
        assertThat(IdentityNotificationListener.keptLine(false, false, false)).as("nothing kept: no line").isEmpty();
    }

    /** #1399: the calendar link comes last in the list, and says what to do about it. */
    @Test
    void theCalendarLinkComesLast() {
        assertThat(IdentityNotificationListener.accessRemovedBody("RESET", 0, List.of(), true)).isEqualTo(
            "You reset your password, so we removed your calendar link. Calendar apps stop updating. Get a new link in Settings › "
                + "Calendar and add it again." + END);
        assertThat(IdentityNotificationListener.accessRemovedBody("RESTORED", 2, List.of("Bot"), true)).isEqualTo(
            "An admin restored your account, so we removed 2 personal tokens, Bot's access and your calendar link. Make new tokens "
                + "in Settings › Developer. Apps will ask you to allow them again the next time you use them. Calendar apps stop "
                + "updating. Get a new link in Settings › Calendar and add it again." + END);
    }
}
