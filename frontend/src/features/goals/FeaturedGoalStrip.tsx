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
export function FeaturedGoalStrip({ clubId, slug }: { clubId: string; slug: string }) {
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
        {!goal.ended && (
          <CheckInButton goalId={goal.id ?? ""} checkedIn={!!goal.challenge.checkedIn} title={goal.title} className="ml-auto" />
        )}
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
      {next && !goal.ended && (goal.progress === "PERSONAL" || goal.joined || goal.canManage) && (
        <button type="button" onClick={() => tick(next.id ?? "", true, next.title)}
                className={buttonVariants({ variant: "primary", className: "ml-auto" })}>
          I'm done: {next.title}
        </button>
      )}
    </section>
  );
}
