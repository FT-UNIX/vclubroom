import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { nextItem, useClubGoals } from "./api";
import { CheckInButton } from "./CheckInButton";
import { Faces } from "./Faces";
import { SegmentedBar } from "./SegmentedBar";
import { StreakCount } from "./StreakCount";
import { useTickWithUndo } from "./useTickWithUndo";

/**
 * The club's featured goal, as a slim strip on the club page (E36-S01): one focal point, finishers' faces only, and a
 * one-tap "I'm done" for my next unfinished item. A featured challenge reads like the goals list instead: streak, who
 * checked in today, and the check-in button. Nothing for non-members, or when nothing is featured.
 */
/** GA-1 (R6D-6, FGA1-1): why a club's goals can't change: archived, or suspended (paused). */
export function readOnlyLine(club: string | undefined, status: string | undefined) {
  const name = club ?? "This club";
  return status === "SUSPENDED" ? `${name} is suspended, so this goal is paused.` : `${name} is archived, so this goal is read-only.`;
}

export function FeaturedGoalStrip({ clubId, slug, readOnly }: {
  clubId: string; slug: string;
  /** GA-1 (R6D-6): set while the club isn't active, saying why (readOnlyLine); no check-in or tick then. */
  readOnly?: string;
}) {
  const { data: goals } = useClubGoals(clubId);
  const tick = useTickWithUndo();
  const goal = goals?.find((g) => g.featured);
  if (!goal) return null;
  const next = nextItem(goal);
  const total = goal.itemCount ?? 0;
  const done = goal.myDone ?? 0;
  const lastDone = [...(goal.items ?? [])].reverse().find((i) => (i.doneCount ?? 0) > 0);
  if (goal.challenge) {
    return (
      <section aria-label="Featured goal" className="flex flex-wrap items-center gap-3 rounded-xl bg-duck-soft px-4 py-3 text-sm text-on-duck-soft">
        <Link to={`/c/${slug}/goals/${goal.id}`} className="font-bold hover:underline">{goal.title}</Link>
        <span><StreakCount value={goal.challenge.currentStreak} /> · {goal.challenge.checkedInCount ?? 0} of {goal.joiners ?? 0} checked in</span>
        {!goal.ended && !readOnly && (
          <CheckInButton goalId={goal.id ?? ""} checkedIn={!!goal.challenge.checkedIn} title={goal.title} className="ml-auto" />
        )}
        {readOnly && <ReadOnly line={readOnly} />}
      </section>
    );
  }
  return (
    <section aria-label="Featured goal" className="flex flex-wrap items-center gap-3 rounded-xl bg-duck-soft px-4 py-3 text-sm text-on-duck-soft">
      <Link to={`/c/${slug}/goals/${goal.id}`} className="font-bold hover:underline">{goal.title}</Link>
      <SegmentedBar done={done} total={total} />
      <span>{done} of {total}{goal.progress === "PERSONAL" ? " by you" : ""}</span>
      {goal.progress === "PERSONAL" && lastDone && (
        <span className="flex items-center gap-1.5 text-xs">
          <Faces people={lastDone.finishers} /> {lastDone.doneCount} of {goal.joiners} at “{lastDone.title}”
        </span>
      )}
      {readOnly && <ReadOnly line={readOnly} />}
      {next && !goal.ended && !readOnly && (goal.progress === "PERSONAL" || goal.joined || goal.canManage) && (
        <button type="button" onClick={() => tick(next.id ?? "", true, next.title)}
                className={buttonVariants({ variant: "primary", className: "ml-auto" })}>
          I'm done: {next.title}
        </button>
      )}
    </section>
  );
}

function ReadOnly({ line }: { line: string }) {
  return <span className="ml-auto text-xs">{line}</span>;
}
