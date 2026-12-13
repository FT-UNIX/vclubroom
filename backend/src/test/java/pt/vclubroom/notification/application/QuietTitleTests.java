package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import pt.vclubroom.calendar.events.EventReminderDue;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.api.JoinPolicy;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.goals.events.GoalItemDueSoon;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.space.api.SpaceAccessPolicy;
import pt.vclubroom.support.events.TicketReplied;
import pt.vclubroom.support.events.TicketSubmitted;

/** #1422: the lock-screen titles say who did what, and where, by name only; never a post's, event's or goal's words. */
class QuietTitleTests {

    private static final UUID LAB = UUID.randomUUID();
    private static final UUID LOUNGE = UUID.randomUUID();
    private static final UUID ANA = UUID.randomUUID();

    private final ClubCatalog clubs = mock(ClubCatalog.class);
    private final SpaceAccessPolicy spaces = mock(SpaceAccessPolicy.class);
    private final UserDirectory users = mock(UserDirectory.class);

    QuietTitleTests() {
        when(clubs.findById(LAB)).thenReturn(Optional.of(new ClubSnapshot(LAB, "lab", "Robot Lab", ClubStatus.ACTIVE, JoinPolicy.values()[0], 1)));
        when(spaces.channelName(LOUNGE)).thenReturn(Optional.of("Lounge"));
        when(users.findById(ANA)).thenReturn(Optional.of(new UserSummary(ANA, "ana", "Ana Silva", null, null, null)));
    }

    @Test
    void aPostSaysWhoPostedWhere() {
        var forum = new ForumNotificationListener(null, spaces, null, users, clubs);
        PostPublished post = new PostPublished(UUID.randomUUID(), LOUNGE, UUID.randomUUID(), LAB, ANA, 1, "Our secret plan", "…", Instant.now());
        assertThat(forum.posted(post)).isEqualTo("Ana Silva posted in Robot Lab › Lounge");
        PostPublished gone = new PostPublished(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), LAB, UUID.randomUUID(), 1,
            "x", "…", Instant.now());
        assertThat(forum.posted(gone)).isEqualTo("Someone posted in Robot Lab");
    }

    @Test
    void eventsSayWhereAndWhenOnly() {
        var calendar = new CalendarNotificationListener(null, spaces, null, null, clubs, ZoneId.of("Europe/Lisbon"));
        assertThat(calendar.in(LAB)).isEqualTo("in Robot Lab");
        assertThat(calendar.in(null)).isEqualTo("on the campus calendar");
        EventReminderDue reminder = new EventReminderDue(UUID.randomUUID(), LAB, UUID.randomUUID(), "Surprise party for Rui",
            Instant.parse("2026-12-19T18:00:00Z"), "DAY_BEFORE", Instant.now(), "Lab 2", false);
        assertThat(calendar.quiet(reminder)).isEqualTo("An event in Robot Lab starts at 18:00 (Lisbon time)");
    }

    @Test
    void aGoalItemSaysWhereOnly() {
        var goals = new GoalNotificationListener(null, clubs);
        GoalItemDueSoon due = new GoalItemDueSoon(LAB, "lab", UUID.randomUUID(), "Read Dune", UUID.randomUUID(), "Chapter 3",
            LocalDate.now(), Set.of());
        assertThat(goals.in(due)).isEqualTo("in Robot Lab");
    }

    @Test
    void supportNoticesCarryHr8sWords() {
        NotificationDispatcher dispatcher = mock(NotificationDispatcher.class);
        var support = new SupportNotificationListener(dispatcher, "https://club.example");
        UUID me = UUID.randomUUID();
        support.on(new TicketSubmitted(UUID.randomUUID(), 17, "T-17", me, "My ex keeps messaging me", Instant.now()));
        support.on(new TicketReplied(UUID.randomUUID(), 17, "T-17", me, "My ex keeps messaging me", UUID.randomUUID(), "We blocked them.",
            Instant.now()));
        ArgumentCaptor<NotificationDraft> drafts = ArgumentCaptor.forClass(NotificationDraft.class);
        verify(dispatcher, org.mockito.Mockito.times(2)).dispatch(drafts.capture(), anyCollection());
        assertThat(drafts.getAllValues()).extracting(NotificationDraft::quietTitle)
            .containsExactly("We got your request T-17", "The Clubroom team answered your request T-17");
    }
}
