import { PartyPopperIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Switch } from "@/shared/ui/switch";
import { type Goal, useMyAnnounce, useShareFinish } from "./api";

/**
 * CG-6 (#1097): finishing is a moment, and it's mine to share. "You finished …!" with Share to club chat; the first
 * time, it asks once whether to announce my finishes in this goal from now on; after that it's a switch here. Nothing
 * is announced unless I choose it, and only where the goal's managers allow it (announceFinish).
 */
export function FinishedCard({ goal }: { goal: Goal }) {
  const goalId = goal.id ?? "";
  const share = useShareFinish(goalId);
  const announce = useMyAnnounce(goalId);
  const [shared, setShared] = useState(false);
  const allowed = !!goal.announceFinish;
  const asked = goal.myAnnounceFinish !== null && goal.myAnnounceFinish !== undefined;
  const onError = (e: Error) => toast.error(e.message);
  return (
    <section aria-labelledby="finished-heading" className="space-y-3 rounded-xl border bg-duck-soft/40 p-4">
      <h3 id="finished-heading" className="flex items-center gap-2 font-semibold">
        <PartyPopperIcon aria-hidden="true" className="size-5" /> You finished {goal.title}!
      </h3>
      {allowed && (
        <>
          {!goal.myAnnounceFinish && (
            <Button size="sm" variant="outline" disabled={share.isPending || shared}
                    onClick={() => share.mutate(undefined, { onSuccess: () => { setShared(true); toast("Shared in the club's chat."); }, onError })}>
              {shared ? "Shared in the club's chat" : "Share to club chat"}
            </Button>
          )}
          {!asked ? (
            <div className="space-y-2 text-sm">
              <p>Announce your finishes in this goal in the club's chat from now on?</p>
              <div className="flex gap-2">
                <Button size="sm" disabled={announce.isPending} onClick={() => announce.mutate(true, { onError })}>Yes, announce them</Button>
                <Button size="sm" variant="ghost" disabled={announce.isPending} onClick={() => announce.mutate(false, { onError })}>No</Button>
              </div>
            </div>
          ) : (
            <label className="flex items-center justify-between gap-4 text-sm">
              <span>Announce my finishes in the club's chat</span>
              <Switch checked={!!goal.myAnnounceFinish} disabled={announce.isPending}
                      onCheckedChange={(on) => announce.mutate(on, { onError })} />
            </label>
          )}
        </>
      )}
    </section>
  );
}
