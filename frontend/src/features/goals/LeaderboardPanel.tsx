import { toast } from "sonner";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { StreakCount } from "./StreakCount";
import { type Goal, type Leaderboard, useHideFromLeaderboard, useLeaderboard } from "./api";
import { describeError } from "@/shared/api/errors";

type Entry = NonNullable<Leaderboard["top"]>[number];

function Row({ entry }: { entry: Entry }) {
  return (
    <li data-me={entry.me ? "" : undefined} className="flex items-center gap-2 py-1.5 text-sm data-[me]:font-medium">
      <span className="w-6 text-right text-muted-foreground tabular-nums">{entry.rank ?? "–"}</span>
      <span aria-hidden="true"><ClubAvatar name={entry.person?.displayName ?? entry.person?.login ?? ""} url={entry.person?.avatarUrl} size="sm" /></span>
      <span className="min-w-0 flex-1 truncate">{entry.me ? "You" : entry.person?.displayName}</span>
      <StreakCount value={entry.currentStreak} />
      <span className="w-20 text-right text-xs text-muted-foreground tabular-nums">longest {entry.longestStreak ?? 0}</span>
    </li>
  );
}

/**
 * A challenge's leaderboard (E36-S03), only when its managers switched it on: top 5 by current streak, plus me. Anyone
 * who joined can hide themselves; hidden people don't shift anyone's rank.
 */
export function LeaderboardPanel({ goal }: { goal: Goal }) {
  const { data: board } = useLeaderboard(goal.id ?? "", !!goal.leaderboard && !!goal.challenge);
  const hide = useHideFromLeaderboard(goal.id ?? "");
  if (!goal.leaderboard || !board) return null;
  const empty = !board.top?.length && !board.me;
  return (
    <section aria-labelledby="leaderboard-heading" className="space-y-2 rounded-xl border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id="leaderboard-heading" className="text-sm font-semibold">Leaderboard</h3>
        {goal.joined && (
          <button type="button" className="text-link text-xs underline underline-offset-4" disabled={hide.isPending}
                  onClick={() => hide.mutate(!board.hidden, { onError: (e) => toast.error(describeError(e)) })}>
            {board.hidden ? "Show me on the leaderboard" : "Hide me from the leaderboard"}
          </button>
        )}
      </div>
      {empty ? <p className="text-sm text-muted-foreground">No one on the board yet. Check in to start a streak.</p> : (
        <ol aria-label="Top streaks" className="divide-y">
          {(board.top ?? []).map((e) => <Row key={e.person?.id} entry={e} />)}
          {board.me && <Row entry={board.me} />}
        </ol>
      )}
      {board.hidden && <p className="text-xs text-muted-foreground">You're hidden: others don't see you here.</p>}
    </section>
  );
}
