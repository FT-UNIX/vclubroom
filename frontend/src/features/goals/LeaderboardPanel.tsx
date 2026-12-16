import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { goalFailure } from "./goalFailures";
import { useQueryClient } from "@tanstack/react-query";
import { StreakCount } from "./StreakCount";
import { type Goal, type Leaderboard, useHideFromLeaderboard, useLeaderboard } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";

type Entry = NonNullable<Leaderboard["top"]>[number];

/** CG-7 (#1750): joiners at 0 left off the board (hand-typed until the API snapshot has it). */
const notCheckedIn = (board: Leaderboard) => (board as Leaderboard & { notCheckedIn?: number }).notCheckedIn ?? 0;

function Row({ entry, tied }: { entry: Entry; tied: boolean }) {
  // CG-7 (#1097): equal streaks share a rank, "2="; no rank for you at 0 or hidden
  const rank = entry.rank == null ? "–" : `${entry.rank}${tied ? "=" : ""}`;
  return (
    <li data-me={entry.me ? "" : undefined} className="flex items-center gap-2 py-1.5 text-sm data-[me]:font-medium">
      <span className="w-7 text-right text-muted-foreground tabular-nums">
        {rank}{tied && <span className="sr-only"> (tied)</span>}
      </span>
      <span aria-hidden="true"><ClubAvatar name={entry.person?.displayName ?? entry.person?.login ?? ""} url={entry.person?.avatarUrl} size="sm" /></span>
      <span className="min-w-0 flex-1 line-clamp-2 break-words">{entry.me ? "You" : entry.person?.displayName}</span>
      <StreakCount value={entry.currentStreak} />
      <span className="w-20 text-right text-xs text-muted-foreground tabular-nums">longest {entry.longestStreak ?? 0}</span>
    </li>
  );
}

/**
 * A challenge's leaderboard (E36-S03), only when its managers switched it on: top 5 by current streak, plus me. Anyone
 * who joined can hide themselves; hidden people don't shift anyone's rank. Ranks and the frozen board of an ended
 * challenge come from the server (#1097).
 */
export function LeaderboardPanel({ goal, club }: { goal: Goal; club?: string }) {
  const boardQuery = useLeaderboard(goal.id ?? "", !!goal.leaderboard && !!goal.challenge);
  const board = boardQuery.data;
  const hide = useHideFromLeaderboard(goal.id ?? "");
  const client = useQueryClient();
  if (!goal.leaderboard || !goal.challenge) return null;
  // GB-1 (#1702): never nothing while it loads or after a failure: the heading, then rows or why there are none
  if (!board) {
    return (
      <section aria-labelledby="leaderboard-heading" className="space-y-2 rounded-xl border p-3">
        <h3 id="leaderboard-heading" className="text-sm font-semibold">Leaderboard</h3>
        {boardQuery.isError
          ? <ErrorState compact what="the leaderboard" onRetry={() => void boardQuery.refetch()} retrying={boardQuery.isRefetching} />
          : <div aria-hidden="true" className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-6" />)}</div>}
      </section>
    );
  }
  const empty = !board.top?.length && !board.me;
  const rows = [...(board.top ?? []), ...(board.me ? [board.me] : [])];
  const tied = (entry: Entry) => entry.rank != null && rows.filter((other) => other.rank === entry.rank).length > 1;
  return (
    <section aria-labelledby="leaderboard-heading" className="space-y-2 rounded-xl border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id="leaderboard-heading" className="text-sm font-semibold">Leaderboard</h3>
        {goal.joined && (
          // GB-2 (PT-30): busy, not disabled, so focus stays; a press while it works does nothing
          <button type="button" className="text-link text-xs underline underline-offset-4 aria-busy:opacity-70" aria-disabled={hide.isPending || undefined} aria-busy={hide.isPending || undefined}
                  onClick={() => { if (!hide.isPending) hide.mutate(!board.hidden, { onError: goalFailure(client, "change the leaderboard", { club }) }); }}>
            {board.hidden ? "Show me on the leaderboard" : "Hide me from the leaderboard"}
          </button>
        )}
      </div>
      {empty ? <p className="text-sm text-muted-foreground">No one on the board yet. Check in to start a streak.</p> : (
        <ol aria-label="Top streaks" className="divide-y">
          {(board.top ?? []).map((e) => <Row key={e.person?.id} entry={e} tied={tied(e)} />)}
          {board.me && <Row entry={board.me} tied={tied(board.me)} />}
        </ol>
      )}
      {/* CG-7 (#1750): people at 0 aren't ranked or named, only counted (me excluded); the server sends it */}
      {notCheckedIn(board) > 0 && (
        <p className="text-xs text-muted-foreground">
          {notCheckedIn(board) === 1 ? "1 person hasn't checked in yet." : `${notCheckedIn(board)} people haven't checked in yet.`}
        </p>
      )}
      {board.hidden && <p className="text-xs text-muted-foreground">You're hidden: others don't see you here.</p>}
    </section>
  );
}
