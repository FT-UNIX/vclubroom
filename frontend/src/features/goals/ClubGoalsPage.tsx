import { ClipboardListIcon } from "lucide-react";
import { can, JoinButton, useMyMembership } from "@/features/membership";
import { ApiError } from "@/shared/api/errors";
import { membersOnlyLine } from "./goalFailures";
import { ErrorState } from "@/shared/ui/ErrorState";
import { useState } from "react";
import { Link, useOutletContext } from "@/shared/navigation";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Goal, useClubGoals } from "./api";
import { NewGoalForm } from "./NewGoalForm";
import { CheckInButton } from "./CheckInButton";
import { StreakCount } from "./StreakCount";
import { SegmentedBar } from "./SegmentedBar";

type Club = { id?: string; slug?: string; status?: string; name?: string; joinPolicy?: string };

function GoalCard({ goal, slug, club }: { goal: Goal; slug?: string; club?: string }) {
  const total = goal.itemCount ?? 0;
  const done = goal.myDone ?? 0;
  const due = goal.items?.find((i) => !i.doneByMe && i.dueOn)?.dueOn;
  return (
    <li>
      <Link to={`/c/${slug}/goals/${goal.id}`} className="block space-y-1.5 p-4 hover:bg-muted/50">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">{goal.title}{goal.featured && <span className="ml-2 text-xs text-muted-foreground">Featured</span>}</span>
          <span className="text-xs text-muted-foreground">{goal.ended ? "Ended" : due ? `Next due ${formatDate(due)}` : ""}</span>
        </div>
        {goal.challenge ? (
          <p className="text-sm text-muted-foreground"><StreakCount value={goal.challenge.currentStreak} /> · {goal.challenge.checkedInCount ?? 0} of {goal.joiners ?? 0} checked in</p>
        ) : (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <SegmentedBar done={done} total={total} />
          <span>{goal.progress === "SHARED" ? `${done} of ${total} done` : goal.joined ? `You: ${done} of ${total}` : "Not joined"}</span>
          {goal.progress === "PERSONAL" && <span>{goal.joiners ?? 0} joined</span>}
        </div>
        )}
      </Link>
      {goal.challenge && !goal.ended && <div className="px-4 pb-3"><CheckInButton goalId={goal.id ?? ""} checkedIn={!!goal.challenge.checkedIn} title={goal.title} club={club} /></div>}
    </li>
  );
}

/** /c/:slug/goals (E36-S01): the club's goals, for members; managers start new ones. */
export function ClubGoalsPage() {
  const club = useOutletContext<Club>();
  const [ended, setEnded] = useState(false);
  const [creating, setCreating] = useState(false);
  const { data: goals, isPending, isError, error, refetch, isRefetching } = useClubGoals(club.id ?? "", ended);
  // failure-copy.md:213 (FX-2): not in the club, the screen's own words with Join club, never the failure box
  const membersOnly = error instanceof ApiError && error.code === "GOALS_MEMBERS_ONLY";
  // GO-1 (#1677): who may start a goal is the club's answer (as events), never the first goal's: with no goals yet,
  // every member was offered New goal and refused after filling it in
  const { data: membership, isPending: membershipPending } = useMyMembership(club.id ?? "");
  const canManage = club.status === "ACTIVE" && can(membership, "GOALS_MANAGE");
  return (
    <>
      <PageHeader title="Goals" level={2} description="What the club is working towards, together."
                  actions={<Button variant="outline" size="sm" onClick={() => setEnded((e) => !e)}>{ended ? "Current goals" : "Ended goals"}</Button>} />
      {creating && club.id && <NewGoalForm clubId={club.id} onDone={() => setCreating(false)} />}
      {/* #1459 review: the empty line waits for the membership, so a manager never sees the members' line first */}
      {isPending || (!goals?.length && !ended && membershipPending) ? <Skeleton className="h-32" /> : membersOnly ? (
        <EmptyState icon={ClipboardListIcon} title={membersOnlyLine(club.name)}
                    action={club.id && club.name ? <JoinButton club={{ id: club.id, name: club.name, status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug }} /> : undefined} />
      ) : isError ? (
        // RE-2 (#1586): the shared failure, with Try again, never the error's own text
        <ErrorState what="the goals" onRetry={refetch} retrying={isRefetching} />
      ) : !goals?.length ? (
        <EmptyState icon={ClipboardListIcon} title={ended ? "No ended goals" : "No goals yet"}
                    // GO-1 (first-run.md): what's next, for whoever's reading
                    description={ended ? undefined : canManage ? "Set one the club can work on together." : "When the club starts one, it shows here."}
                    action={!ended && canManage && !creating ? <Button onClick={() => setCreating(true)}>New goal</Button> : undefined} />
      ) : (
        <div className="space-y-3">
          {!ended && canManage && !creating && <Button onClick={() => setCreating(true)}>New goal</Button>}
          <ul aria-label="Goals" className="divide-y rounded-xl border">
            {goals.map((goal) => <GoalCard key={goal.id} goal={goal} slug={club.slug} club={club.name} />)}
          </ul>
        </div>
      )}
    </>
  );
}
