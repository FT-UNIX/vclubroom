package pt.vclubroom.goals.application;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/** What the goals API answers (E36-S01). Finishers are listed; who hasn't finished never is. */
public final class GoalViews {

    private GoalViews() {
    }

    /**
     * One item. doneCount: joiners who finished it (personal) or 1/0 (shared); finishers: up to 5 faces; doneByMe: mine
     * (personal) or its status (shared).
     */
    public record ItemView(UUID id, String title, LocalDate dueOn, int position, boolean doneByMe, int doneCount,
                           List<UserSummary> finishers, UserSummary tickedBy, Instant tickedAt) { }

    /**
     * A goal. joiners: people who joined (personal goals; the denominator); joined: whether I did; myDone: items I
     * finished (personal) or items done (shared); canManage: I hold Manage goals; ended: ended by a manager or past its
     * last due date, so read-only. Shared items carry who ticked them and when.
     */
    public record GoalView(UUID id, UUID clubId, String title, String description, String kind, String progress,
                           UUID threadPostId, boolean featured, boolean archived, boolean ended, Instant createdAt, int itemCount, int myDone,
                           int joiners, boolean joined, boolean canManage, List<ItemView> items,
                           String cadence, Challenge challenge, boolean leaderboard, boolean announceFinish,
                           boolean announceMyFinishes,       // #1097 (CG-6): my choice; Rust serves goals, Java says false
                           @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, format = "date")
                           java.time.LocalDate endsOn) { }    // #1375 (GO-2): its last club day; Rust serves it

    /** One row of a challenge's leaderboard (E36-S03). rank is null for me when I'm hidden. */
    public record LeaderboardEntry(Integer rank, UserSummary person, int currentStreak, int longestStreak, boolean me) { }

    /** Top 5 of those who show themselves, plus me if I'm not among them; hidden: whether I hide myself. */
    public record Leaderboard(List<LeaderboardEntry> top, LeaderboardEntry me, boolean hidden) { }

    /**
     * A challenge as I see it (E36-S02): whether I checked in this period, how many joiners did, my streaks, and the
     * recent periods (14 days or 8 weeks) as DONE, NAPPED, MISSED or OPEN.
     */
    public record Challenge(boolean checkedIn, int checkedInCount, int currentStreak, int longestStreak,
                            List<Streaks.Day> recent) { }

    public record NewItem(String title, LocalDate dueOn) { }

    /** endsOn or lengthDays (7, 30 or 100, challenges only): #1375 (GO-2), served by Rust. */
    public record NewGoal(String title, String description, String kind, String progress, List<NewItem> items, String cadence,
                          java.time.LocalDate endsOn, Integer lengthDays) { }

    public record GoalChange(String title, String description, Boolean featured, Boolean archived, UUID threadPostId,
                             Boolean leaderboard, Boolean announceFinish,
                             @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, format = "date",
                                 description = "#1375: left out keeps it, null clears it")
                             java.time.LocalDate endsOn) { }
}
