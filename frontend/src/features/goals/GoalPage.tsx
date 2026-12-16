import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { toast } from "sonner";
import { BackLink } from "@/shared/ui/BackLink";
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext, useParams } from "@/shared/navigation";
import { formatDate, formatDateTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { changeGoalKey, useAnnounceMyFinishes, useChangeGoal, useDeleteGoal, useGoal, useJoinGoal, useShareFinish } from "./api";
import { Faces } from "./Faces";
import { CheckInButton } from "./CheckInButton";
import { readOnlyLine } from "./readOnlyLine";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { FinishedCard } from "./FinishedCard";
import { SegmentedBar } from "./SegmentedBar";
import { StreakRow } from "./StreakRow";
import { useTickWithUndo } from "./useTickWithUndo";
import { UNDO_MS, useUndoable } from "@/shared/ui/useUndoable";
import { Switch } from "@/shared/ui/switch";
import { reopenDay, reopenLine } from "./endsOn";
import { goalKeys } from "./keys";
import { failedLoad } from "@/shared/ui/failedLoad";
import { ApiError } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";
import { isolate, personName } from "@/shared/lib/bidi";
import { JoinButton, membershipKeys } from "@/features/membership";
import { clubKeys } from "@/features/clubs";
import { membersOnlyLine } from "./goalFailures";

/** /c/:slug/goals/:goalId (E36-S01): its items, mine or everyone's, joining, ticking, and managing. */
export function GoalPage() {
  const { goalId = "" } = useParams();
  const club = useOutletContext<{ id?: string; slug?: string; name?: string; status?: string; joinPolicy?: string }>();
  // GA-1 (R6D-6): an archived club's goals can be read, not ticked, checked in to or changed
  const clubOpen = !club.status || club.status === "ACTIVE";
  const goalQuery = useGoal(goalId);
  const { data: goal, isPending, error: answered } = goalQuery;
  // M-1b (#1854): asking again for a goal that failed (as the live connection's connect does) puts it back to pending,
  // its error cleared (TanStack v5), so the page blinked to a skeleton and lost focus. It keeps the failure it showed
  // until there's an answer: the skeleton only with neither a goal nor a failure
  const [lastError, setLastError] = useState<unknown>(null);
  if (answered && answered !== lastError) setLastError(answered);
  if (!answered && goal !== undefined && lastError) setLastError(null);
  const error = answered ?? (isPending ? lastError : null);
  const shownQuery = { ...goalQuery, isError: !!error, isRefetching: goalQuery.isRefetching || (!answered && !!error && goalQuery.isFetching) };
  // M-1 (#1829 review): no longer in the club is its own state (as ClubGoalsPage's), never "isn't available"
  const membersOnly = error instanceof ApiError && error.code === "GOALS_MEMBERS_ONLY";
  const gone = !membersOnly && error instanceof ApiError && (error.status === 404 || error.status === 403);
  const membersOnlyId = useId();
  const [view, setView] = useState<"mine" | "everyone">("mine");
  const [deleting, setDeleting] = useState(false);
  const [ending, setEnding] = useState(false);
  const queryClient = useQueryClient();
  const reopenedToast = useRef<string | number | null>(null);    // GL-1 review: its Undo goes once End or Reopen is pressed again
  const join = useJoinGoal(goalId);
  const announceMine = useAnnounceMyFinishes(goalId);
  const share = useShareFinish(goalId);
  const undo = useUndoable();
  const change = useChangeGoal(goalId);
  const remove = useDeleteGoal(goalId);
  const tick = useTickWithUndo({ goal: goal?.title, club: club.name });
  const navigate = useNavigate();
  usePageTitle(gone ? "Goal isn't available" : membersOnly ? "Goals" : goal?.title ?? "Goal");

  // M-1: the club's header still said Member; the club and the membership are read again, and focus goes to the line
  useEffect(() => {
    if (!membersOnly) return;
    // M-1b (#1852): only when what we hold still says member (it changed); a fresh visit by someone outside the club
    // reads nothing again, so the page doesn't restart with a skeleton and a second heading
    const held = queryClient.getQueryData<{ member?: boolean }>(membershipKeys.me(club.id ?? ""));
    if (held?.member) {
      void queryClient.invalidateQueries({ queryKey: membershipKeys.me(club.id ?? "") });
      void queryClient.invalidateQueries({ queryKey: clubKeys.detail(club.slug ?? "") });
      // M-1c (#1854): and the member count ("3 members"), which is keyed by the club's id, not its slug
      void queryClient.invalidateQueries({ queryKey: membershipKeys.summary(club.id ?? "") });
    }
    const id = window.setTimeout(() => document.getElementById(membersOnlyId)?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [membersOnly, queryClient, club.id, club.slug, membersOnlyId]);

  // EG-3 (#1829): a goal that ends while it's open (a Check in answered GOAL_ENDED) loses its Check in button; focus goes
  // to the line that takes its place, never to the page
  const endedLine = useRef<HTMLParagraphElement>(null);
  const ended = !!goal?.ended;
  const wasEnded = useRef(ended);
  useEffect(() => {
    if (wasEnded.current === ended) return;
    wasEnded.current = ended;
    if (!ended) return;
    const id = window.setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      endedLine.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [ended]);
  if (isPending && !error) return <Skeleton className="h-48" />;
  // EO-26 (S-3): missing or not mine read "isn't available", never the server's words; any other failure, Try again
  const failed = gone || membersOnly ? null : failedLoad(shownQuery, "this goal");
  if (failed) return failed;
  // failure-copy.md:209: the screen's own words with Join club
  if (membersOnly) {
    return <EmptyState title={membersOnlyLine(club.name)} titleId={membersOnlyId}
                       action={club.id && club.name ? <JoinButton club={{ id: club.id, name: club.name, status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug }} /> : undefined} />;
  }
  if (gone || !goal) return <EmptyState title="This goal isn't available." />;
  const personal = goal.progress === "PERSONAL";
  const total = goal.itemCount ?? 0;
  const done = goal.myDone ?? 0;
  const writable = !goal.ended && clubOpen;
  const canTick = writable && (personal || goal.joined || goal.canManage);
  const onError = (e: Error) => toastError(e, "change the goal");
  // #1097 (R2CG-29): leaving goes at once with Undo; progress is kept 30 days anyway (U-125 A)
  const joined = !!goal.joined && !undo.isHidden("leave");
  const leave = () => undo.run("leave", { action: "leave the goal", message: `You left ${isolate(goal.title)}.`, commit: () => join.mutateAsync(false) });
  const dropReopenedUndo = () => {
    if (reopenedToast.current !== null && typeof toast.dismiss === "function") toast.dismiss(reopenedToast.current);
    reopenedToast.current = null;
  };
  const changing = change.isPending;                                  // End or Reopen waits for its answer (GL-1 review)
  // F460-3: the last day Reopen works, for the line; without one (an older server) Reopen shows with no line, and the
  // server still refuses a late one
  const reopenUntil = goal.archived ? reopenDay(goal.reopenUntil) : null;
  const canReopen = goal.archived && (!goal.reopenUntil || reopenUntil !== null);
  const reopen = () => change.mutate({ archived: false }, {
    // GL-1: a page from before the 7 days ran out says so, and reads the goal again (its Reopen goes)
    onError: (error) => {
      toastError(error, "reopen it", { known: { GOAL_REOPEN_EXPIRED: `${isolate(goal.title)} ended more than 7 days ago, so it can't be reopened.` } });
      if (error instanceof ApiError && error.code === "GOAL_REOPEN_EXPIRED") void queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
    onSuccess: () => {
      reopenedToast.current = toast.success(`${isolate(goal.title)} is open again.`, { duration: UNDO_MS, action: {
        // GL-1: undoing ends it again, with no Undo of its own; nobody is told twice (with #1391's GOAL_ENDED, sent once)
        label: "Undo", onClick: (event) => {
          // GL-1 review: read now, not from the render that made the toast, so a change still out can't race; the
          // toast stays, so Undo can be pressed again once it's saved
          if (queryClient.isMutating({ mutationKey: changeGoalKey(goalId) }) > 0) { event.preventDefault(); return; }
          reopenedToast.current = null;
          change.mutate({ archived: true }, { onError, onSuccess: () => toast.success(`${isolate(goal.title)} ended.`) });
        },
      } });
    },
  });
  const shareFinish = () => share.mutate(undefined, {
    onSuccess: () => toast.success(`Shared in ${isolate(club.name ?? "the club")}'s chat.`),
    onError: (e) => toastError(e, "share it", { known: { GOAL_ANNOUNCE_OFF: `${isolate(club.name ?? "This club")} doesn't share finishes in chat any more.` } }),   // GF-3
  });
  // the tick that finishes my own goal: "You finished …!", with Share in chat when that's mine to do (F457-1)
  const finishing = (doneByMe?: boolean) => personal && !goal.challenge && joined && !doneByMe && done + 1 >= total
    ? { goal: goal.title, share: goal.announceFinish && !goal.announceMyFinishes ? shareFinish : undefined } : undefined;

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
        {/* GL-1: managers see how long Reopen lasts; after that, neither the line nor Reopen */}
        {goal.canManage && goal.archived && reopenUntil && <p className="text-sm text-muted-foreground">{reopenLine(reopenUntil)}</p>}
        {goal.description && <p dir="auto" className="text-sm whitespace-pre-wrap">{goal.description}</p>}
        {!clubOpen && <p className="text-sm text-muted-foreground">{readOnlyLine(club.name, club.status)}</p>}
        {goal.challenge ? (
          <div className="space-y-2">
            <StreakRow challenge={goal.challenge} cadence={goal.cadence} />
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {writable ? <CheckInButton goalId={goal.id ?? ""} checkedIn={!!goal.challenge.checkedIn} title={goal.title} club={club.name} />
                : goal.ended && <p ref={endedLine} tabIndex={-1} className="font-medium outline-hidden">This goal has ended.</p>}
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
          {writable && (joined
            ? <Button variant="outline" size="sm" onClick={leave}>Leave goal</Button>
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
      {/* GM-1 (#1459): a shared goal I haven't joined says why its boxes don't tick (until U-129, v1.7.0) */}
      {!goal.challenge && writable && !personal && !goal.joined && !goal.canManage && (
        <p className="text-sm text-muted-foreground">Join this goal to tick its items.</p>
      )}
      {!goal.challenge && <ol aria-label="Items" className="divide-y rounded-xl border">
        {goal.items?.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-3 p-3">
            <button type="button" disabled={!canTick} aria-pressed={!!item.doneByMe}
                    aria-label={item.doneByMe ? `Mark "${isolate(item.title)}" not done` : `Mark "${isolate(item.title)}" done`}
                    onClick={() => tick(item.id ?? "", !item.doneByMe, item.title, finishing(item.doneByMe))}
                    className={cn("flex size-11 shrink-0 items-center justify-center rounded-lg border-2 transition-colors disabled:opacity-50",
                      item.doneByMe ? "border-duck bg-duck text-on-duck" : "border-border hover:bg-muted")}>
              {item.doneByMe && <CheckIcon aria-hidden="true" className="size-5" />}
            </button>
            <div className="min-w-0 flex-1 text-sm">
              <p className={cn("font-medium", item.doneByMe && view === "mine" && "line-through decoration-2 text-muted-foreground")}>{item.title}</p>
              <p className="text-xs text-muted-foreground">
                {item.dueOn ? `Due ${formatDate(item.dueOn)}` : "No due date"}
                {!personal && item.tickedBy && ` · ticked by ${personName(item.tickedBy)}${item.tickedAt ? `, ${formatDateTime(item.tickedAt)}` : ""}`}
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
      {/* CG-6 (F457-1): mine to choose, only where the goal's managers allow sharing; off until I turn it on. #1750: on a
          shared goal once I've joined; on my own one from the start (turning it on joins quietly) */}
      {writable && goal.announceFinish && (personal || joined) && (
        <SwitchRow label="Announce my finishes" hint={`When you finish, a short message goes to ${isolate(club.name ?? "the club")}'s chat.`}
                   checked={!!goal.announceMyFinishes} busy={announceMine.isPending}
                   onChange={(on) => announceMine.mutate(on, { onError: (e) => toastError(e, "change the goal", {
                     // #1750 (failure-copy GOAL_NOT_JOINED): a stale page, pressed after leaving
                     known: { GOAL_NOT_JOINED: goal.challenge ? "Join this challenge first." : "Join this goal first." } }) })} />
      )}
      {personal && !goal.challenge && joined && total > 0 && done >= total && <FinishedCard goal={goal} clubName={club.name} />}
      {goal.challenge && <LeaderboardPanel goal={goal} club={club.name} />}
      {goal.canManage && clubOpen && (
        <section aria-label="Manage this goal" className="flex flex-wrap gap-2 border-t pt-4">
          {/* F457-2: switches with a fixed label, not pressed buttons whose words change */}
          {writable && (
            <div className="basis-full space-y-3">
              {goal.challenge && (
                <SwitchRow label="Leaderboard" checked={!!goal.leaderboard} busy={change.isPending}
                           onChange={(on) => change.mutate({ leaderboard: on }, { onError })} />
              )}
              {/* CG-6: the goal's switch only allows sharing; each member chooses for themselves */}
              <SwitchRow label="Members can share their finishes in chat" hint="Each member chooses for themselves."
                         checked={!!goal.announceFinish} busy={change.isPending}
                         onChange={(on) => change.mutate({ announceFinish: on }, { onError })} />
            </div>
          )}
          {writable && (
            <Button variant="outline" size="sm" onClick={() => change.mutate({ featured: !goal.featured }, { onError })}>
              {goal.featured ? "Stop featuring" : "Feature on the club page"}
            </Button>
          )}
          {/* GL-1: ending tells everyone who joined (#1391), so it asks first; reopening is a quiet correction, with Undo */}
          {(!goal.archived || canReopen) && (
            <Button variant="outline" size="sm" aria-disabled={changing || undefined}
                    onClick={() => { if (changing) return; dropReopenedUndo(); if (goal.archived) reopen(); else setEnding(true); }}>
              {/* F460-2: says it's working while the reopen is out */}
              {!goal.archived ? "End goal" : changing && change.variables?.archived === false ? "Reopening…" : "Reopen goal"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setDeleting(true)}>Delete…</Button>
        </section>
      )}
      {/* GL-1: once it has ended, the server tells nobody again, and the confirm says so */}
      <ConfirmDialog action="end the goal" open={ending} title={goal.endedBefore ? `End ${isolate(goal.title)} again?` : `End ${isolate(goal.title)}?`}
                     // the notice is #1391's (GOAL_ENDED, with #489's endedBefore): its sentence comes only with it, so the
                     // words and the behaviour arrive together; until then nobody is told, and the confirm says nothing of it
                     description={goal.endedBefore ? "Everyone who joined was told when it first ended, so nobody is told again."
                       : `${goal.endedBefore === false ? "Everyone who joined is told it ended. " : ""}It moves to Ended. You can reopen it within 7 days.`}
                     confirmLabel="End goal" onClose={() => setEnding(false)}
                     // no Undo: the notices have gone (GL-1)
                     onConfirm={() => change.mutateAsync({ archived: true }).then(() => { toast.success(`${isolate(goal.title)} ended.`); })} />
      <ConfirmDialog action="delete the goal" open={deleting} title={`Delete "${isolate(goal.title)}"?`} description="Its items and everyone's progress go too. This can't be undone."
                     confirmLabel="Delete" onClose={() => setDeleting(false)}
                     onConfirm={() => remove.mutateAsync(undefined).then(() => navigate(`/c/${club.slug}/goals`))} />
    </div>
  );
}

/** A labelled switch with an optional hint under it (F457-2); while saving it stays focusable (aria-disabled). */
function SwitchRow({ label, hint, checked, busy, onChange }: {
  label: string; hint?: string; checked: boolean; busy: boolean; onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 text-sm">
      <div>
        <label htmlFor={id} className="font-medium">{label}</label>
        {hint && <p id={`${id}-hint`} className="text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} aria-describedby={hint ? `${id}-hint` : undefined} aria-disabled={busy || undefined}
              onCheckedChange={(on) => { if (!busy) onChange(on); }} />
    </div>
  );
}
