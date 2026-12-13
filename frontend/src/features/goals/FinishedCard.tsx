import { PartyPopperIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { type Goal, useShareFinish } from "./api";

/**
 * CG-6 (#1097, F457-1): my own finished row. "You finished …!", and Share in chat when the goal's managers allow
 * sharing and I don't announce my finishes already (then it went by itself). Nothing is shared unless I choose it.
 */
export function FinishedCard({ goal, clubName }: { goal: Goal; clubName?: string }) {
  const share = useShareFinish(goal.id ?? "", clubName);
  const [shared, setShared] = useState(false);
  const offer = !!goal.announceFinish && !goal.announceMyFinishes;
  return (
    <section aria-labelledby="finished-heading" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-duck-soft/40 p-4">
      <h3 id="finished-heading" className="flex items-center gap-2 font-semibold">
        <PartyPopperIcon aria-hidden="true" className="size-5" /> You finished {goal.title}!
      </h3>
      {offer && (shared ? <p role="status" className="text-sm">Shared in {clubName ?? "the club"}'s chat.</p> : (
        <Button size="sm" variant="outline" disabled={share.isPending}
                onClick={() => share.mutate(undefined, {
                  onSuccess: () => { setShared(true); toast.success(`Shared in ${clubName ?? "the club"}'s chat.`); },
                  onError: (e) => toast.error(e.message),
                })}>
          Share in chat
        </Button>
      ))}
    </section>
  );
}
