import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { BackLink } from "@/shared/ui/BackLink";
import { useState } from "react";
import { useNavigate, useOutletContext, useParams } from "@/shared/navigation";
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
import { readOnlyLine } from "./readOnlyLine";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { SegmentedBar } from "./SegmentedBar";
import { StreakRow } from "./StreakRow";
import { useTickWithUndo } from "./useTickWithUndo";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { ApiError } from "@/shared/api/errors";
import { isolate } from "@/shared/lib/bidi";

/** /c/:slug/goals/:goalId (E36-S01): its items, mine or everyone's, joining, ticking, and managing. */
export function GoalPage() {
  const { goalId = "" } = useParams();
  const club = useOutletContext<{ slug?: string; name?: string; status?: string }>();
  // GA-1 (R6D-6): an archived club's goals can be read, not ticked, checked in to or changed
  const clubOpen = !club.status || club.status === "ACTIVE";
  const goalQuery = useGoal(goalId);
  const { data: goal, isPending, error } = goalQuery;
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 403);
  const [view, setView] = useState<"mine" | "everyone">("mine");
  const [deleting, setDeleting] = useState(false);
  const join = useJoinGoal(goalId);
  const change = useChangeGoal(goalId);
  const remove = useDeleteGoal(goalId);
  const tick = useTickWithUndo();
  const navigate = useNavigate();
  usePageTitle(gone ? "Goal isn't available" : goal?.title ?? "Goal");

  if (isPending) return <Skeleton className="h-48" />;
  // EO-26 (S-3): missing or not mine read "isn't available", never the server's words; any other failure, Try again
  const failed = gone ? null : failedLoad(goalQuery, "this goal");
  if (failed) return failed;
  if (gone || !goal) return <EmptyState title="This goal isn't available." />;
  const personal = goal.progress === "PERSONAL";
  const total = goal.itemCount ?? 0;
  const done = goal.myDone ?? 0;
  const writable = !goal.ended && clubOpen;
  const canTick = writable && (personal || goal.joined || goal.canManage);
  const onError = (e: Error) => toastError(e, "change the goal");

  return (
    <div className="max-w-2xl space-y-4">
      <BackLink to={`/c/${club.slug}/goals`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden="true" className="size-4" /> Goals
      </BackLink>
      <header className="space-y-2">
        <h2 dir="auto" className="text-2xl font-semibold">{goal.title}</h2>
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
              <span className="text-muted-foreground">{goal.challenge.checkedInCount ?? 0} of {goal.joiners ?? 0} checked in {goal.cadence === "WEEKLY" ? "this week" : "today"} · days end at 04:00</span>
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
            ? <Button variant="outline" size="sm" onClick={() => join.mutate(false, { onError })}>Leave goal</Button>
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
                    aria-label={item.doneByMe ? `Mark "${isolate(item.title)}" not done` : `Mark "${isolate(item.title)}" done`}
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
      {goal.challenge && <LeaderboardPanel goal={goal} />}
      {goal.canManage && clubOpen && (
        <section aria-label="Manage this goal" className="flex flex-wrap gap-2 border-t pt-4">
          {writable && goal.challenge && (
            <Button variant="outline" size="sm" aria-pressed={!!goal.leaderboard}
                    onClick={() => change.mutate({ leaderboard: !goal.leaderboard }, { onError })}>
              {goal.leaderboard ? "Turn off the leaderboard" : "Turn on a leaderboard"}
            </Button>
          )}
          {writable && (
            <Button variant="outline" size="sm" aria-pressed={!!goal.announceFinish}
                    onClick={() => change.mutate({ announceFinish: !goal.announceFinish }, { onError })}>
              {goal.announceFinish ? "Don't announce in chat when finished" : "Announce in chat when finished"}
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
          <Button variant="outline" size="sm" onClick={() => setDeleting(true)}>Delete…</Button>
        </section>
      )}
      <ConfirmDialog action="delete the goal" open={deleting} title={`Delete "${isolate(goal.title)}"?`} description="Its items and everyone's progress go too. This can't be undone."
                     confirmLabel="Delete" onClose={() => setDeleting(false)}
                     onConfirm={() => remove.mutateAsync(undefined).then(() => navigate(`/c/${club.slug}/goals`))} />
    </div>
  );
}
