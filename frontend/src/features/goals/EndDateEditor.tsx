import { useId, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { type Goal, useChangeGoal } from "./api";
import { clubToday, formatClubDay } from "./endsOn";
import { type Ends, EndsFields } from "./NewGoalForm";

/**
 * GO-2 (#1375): a manager changes when a running goal ends. Save asks first only when the goal would end sooner:
 * "End Robot 30 on Fri 8 Jan instead of Fri 15 Jan?", or gets an end for the first time (GF-1): "End Robot 30 on Fri
 * 8 Jan?". (Edit goal, GO-1, takes this over when it ships.)
 */
export function EndDateEditor({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const id = useId();
  const change = useChangeGoal(goal.id ?? "");
  const today = clubToday();
  const [ends, setEnds] = useState<Ends>(goal.endsOn ? "DATE" : "NONE");
  const [endsOn, setEndsOn] = useState(goal.endsOn ?? "");
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const next = ends === "DATE" ? endsOn : null;

  const save = () => change.mutateAsync({ endsOn: next }).then(
    () => { toast.success("End date changed."); onClose(); },
    (err: Error) => {
      if (err instanceof ApiError && err.problem?.code === "GOAL_END_DATE") setError(err.message);
      else toast.error(err.message);
    });

  return (<>
    <form noValidate className="basis-full space-y-3 rounded-lg border p-3" onSubmit={(e) => {
      e.preventDefault();
      if (ends === "DATE" && (!endsOn || endsOn < today)) {
        setError("Pick an end date from today on.");
        document.getElementById(`${id}-ends-on`)?.focus();
        return;
      }
      if (next && (!goal.endsOn || next < goal.endsOn)) setAsking(true);
      else void save();
    }}>
      <EndsFields id={id} challenge={false} ends={ends} endsOn={endsOn} today={today} error={error}
                  onEnds={(v) => { setEnds(v); setError(undefined); }} onEndsOn={(v) => { setEndsOn(v); setError(undefined); }} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" aria-disabled={change.isPending || undefined}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </form>
    <ConfirmDialog open={asking} tone="default" confirmLabel="Change end date" busyLabel="Changing…"
                     title={goal.endsOn
                       ? `End ${goal.title} on ${formatClubDay(next ?? "", today)} instead of ${formatClubDay(goal.endsOn, today)}?`
                       : `End ${goal.title} on ${formatClubDay(next ?? "", today)}?`}
                     description="It ends at the end of that day. Nobody can check in after it."
                     onClose={() => setAsking(false)} onConfirm={save} />
  </>);
}
