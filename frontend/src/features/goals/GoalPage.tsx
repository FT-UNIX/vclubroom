import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { useState } from "react";
import { useNavigate, useOutletContext, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDate, formatDateTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useChangeGoal, useDeleteGoal, useGoal, useJoinGoal } from "./api";
import { Faces } from "./Faces";
import { CheckInButton } from "./CheckInButton";
import { readOnlyLine } from "./FeaturedGoalStrip";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { FinishedCard } from "./FinishedCard";
import { SegmentedBar } from "./SegmentedBar";
import { StreakRow } from "./StreakRow";
import { useTickWithUndo } from "./useTickWithUndo";

/** /c/:slug/goals/:goalId (E36-S01): its items, mine or everyone's, joining, ticking, and managing. */
export function GoalPage() {
  const { goalId = "" } = useParams();
  const club = useOutletContext<{ slug?: string; name?: string; status?: string }>();
  // GA-1 (R6D-6): an archived club's goals can be read, not ticked, checked in to or changed
  const clubOpen = !club.status || club.status === "ACTIVE";
  const { data: goal, isPending, isError, error } = useGoal(goalId);
  const [view, setView] = useState<"mine" | "everyone">("mine");
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const join = useJoinGoal(goalId);
  const change = useChangeGoal(goalId);
  const remove = useDeleteGoal(goalId);
  const tick = useTickWithUndo();
  const navigate = useNavigate();
  usePageTitle(goal?.title ?? "Goal");

  if (isPending) return <Skeleton className="h-48" />;
  if (isError || !goal) return <EmptyState title="Goal not found" description={error?.message} />;
  const personal = goal.progress === "PERSONAL";
  const total = goal.itemCount ?? 0;
  const done = goal.myDone ?? 0;
  const writable = !goal.ended && clubOpen;
  const canTick = writable && (personal || goal.joined || goal.canManage);
  const onError = (e: Error) => toast.error(e.message);

  return (
    <div className="max-w-2xl space-y-4">
      <BackLink to={`/c/${club.slug}/goals`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden="true" className="size-4" /> Goals
      </BackLink>
      <header className="space-y-2">
        <h2 className="text-2xl font-semibold">{goal.title}</h2>
        <p className="text-sm text-muted-foreground">
          {goal.kind === "MILESTONES" ? "Milestones" : goal.kind === "CHALLENGE" ? (goal.cadence === "WEEKLY" ? "Weekly challenge" : "Daily challenge") : "Checklist"} · {personal ? `each member's own · ${goal.joiners ?? 0} joined` : "shared by the club"}
          {goal.ended && " · Ended"}
        </p>
        {goal.description && <p className="text-sm whitespace-pre-wrap">{goal.description}</p>}
        {!clubOpen && <p className="text-sm text-muted-foreground">{readOnlyLine(club.name, club.status)}</p>}
        {goal.challenge ? (
          <div className="space-y-2">
            <StreakRow challenge={goal.challenge} />
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {writable && <CheckInButton goalId={goal.id ?? ""} checkedIn={!!goal.challenge.checkedIn} title={goal.title} />}
              <span className="text-muted-foreground">{goal.challenge.checkedInCount ?? 0} of {goal.joiners ?? 0} checked in {goal.cadence === "WEEKLY" ? "this week" : "today"} · days end at 4 a.m.</span>
            </div>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <SegmentedBar done={done} total={total} />
          <span>{personal ? `${done} of ${total} done by you` : `${done} of ${total} done`}</span>
        </div>
        )}
        <div className="flex flex-wrap gap-2">
          {writable && (goal.joined
            ? <Button variant="outline" size="sm" onClick={() => setLeaving(true)}>Leave goal…</Button>
            : <Button size="sm" onClick={() => join.mutate(true, { onError })}>Join this goal</Button>)}
          {personal && !goal.challenge && (
            <div role="group" aria-label="Show" className="inline-flex rounded-lg border p-0.5">
              {(["mine", "everyone"] as const).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
                        className={cn("rounded-md px-3 py-1 text-sm", view === v ? "bg-muted font-medium" : "text-muted-foreground")}>
                  {v === "mine" ? "Mine" : "Everyone"}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      {!goal.challenge && <ol aria-label="Items" className="divide-y rounded-xl border">
        {goal.items?.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 p-3">
            <button type="button" disabled={!canTick} aria-pressed={!!item.doneByMe}
                    aria-label={item.doneByMe ? `Mark "${item.title}" not done` : `Mark "${item.title}" done`}
                    onClick={() => tick(item.id ?? "", !item.doneByMe, item.title)}
                    className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg border-2 transition-colors disabled:opacity-50",
                      item.doneByMe ? "border-duck bg-duck text-on-duck" : "border-border hover:bg-muted")}>
              {item.doneByMe && <CheckIcon aria-hidden="true" className="size-5" />}
            </button>
            <div className="min-w-0 flex-1 text-sm">
              <p className={cn("font-medium", item.doneByMe && view === "mine" && "line-through decoration-2 opacity-70")}>{item.title}</p>
              <p className="text-xs text-muted-foreground">
                {item.dueOn ? `Due ${formatDate(item.dueOn)}` : "No due date"}
                {!personal && item.tickedBy && ` · ticked by ${item.tickedBy.displayName ?? item.tickedBy.login}${item.tickedAt ? `, ${formatDateTime(item.tickedAt)}` : ""}`}
              </p>
            </div>
            {personal && view === "everyone" && (
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <Faces people={item.finishers} more={Math.max(0, (item.doneCount ?? 0) - (item.finishers?.length ?? 0))} />
                {item.doneCount ?? 0} of {goal.joiners ?? 0}
              </span>
            )}
          </li>
        ))}
      </ol>}
      {personal && !goal.challenge && goal.joined && total > 0 && done >= total && <FinishedCard goal={goal} />}
      {goal.challenge && <LeaderboardPanel goal={goal} />}
      {goal.canManage && clubOpen && (
        <section aria-label="Manage this goal" className="flex flex-wrap gap-2 border-t pt-4">
          {/* CG-5 (#1097): goals no longer end by themselves; managers are nudged when every date has passed */}
          {writable && goal.allPastDue && (
            <p role="status" className="basis-full rounded-lg bg-muted px-3 py-2 text-sm">All items are past their dates. End goal or add an end date.</p>
          )}
          {writable && goal.challenge && (
            <Button variant="outline" size="sm" aria-pressed={!!goal.leaderboard}
                    onClick={() => change.mutate({ leaderboard: !goal.leaderboard }, { onError })}>
              {goal.leaderboard ? "Turn off the leaderboard" : "Turn on a leaderboard"}
            </Button>
          )}
          {writable && (
            <Button variant="outline" size="sm" aria-pressed={!!goal.announceFinish}
                    onClick={() => change.mutate({ announceFinish: !goal.announceFinish }, { onError })}>
              {/* CG-6: the goal's switch only allows sharing; each member chooses for themselves */}
              {goal.announceFinish ? "Don't let members share finishes in chat" : "Let members share finishes in chat"}
            </Button>
          )}
          {writable && (
            <Button variant="outline" size="sm" onClick={() => change.mutate({ featured: !goal.featured }, { onError })}>
              {goal.featured ? "Stop featuring" : "Feature on the club page"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => change.mutate({ archived: !goal.archived }, { onError })}>
            {goal.archived ? "Reopen goal" : "End goal"}
          </Button>
          <Button variant="outline" size="sm" className="text-destructive" onClick={() => setDeleting(true)}>Delete</Button>
        </section>
      )}
      {/* R2CG-29 (#1097): leaving used to drop your progress in one tap. It's kept 30 days now (U-125 A) */}
      <ConfirmDialog open={leaving} title={`Leave ${goal.title}?`} tone="default" confirmLabel="Leave" busyLabel="Leaving…"
                     description="Your progress is kept for 30 days: join again in that time to pick up where you left off."
                     onClose={() => setLeaving(false)}
                     onConfirm={() => join.mutateAsync(false).then(() => toast(`You left ${goal.title}.`))} />
      <ConfirmDialog open={deleting} title={`Delete "${goal.title}"?`} description="Its items and everyone's progress go too. This can't be undone."
                     confirmLabel="Delete" onClose={() => setDeleting(false)}
                     onConfirm={() => remove.mutateAsync(undefined).then(() => navigate(`/c/${club.slug}/goals`))} />
    </div>
  );
}
