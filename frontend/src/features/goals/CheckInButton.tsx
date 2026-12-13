import { CheckIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { useCheckIn } from "./api";
import { celebrate } from "./celebrate";
import { describeError } from "@/shared/api/errors";

/** One-tap check-in for a challenge (E36-S02), undone with a second tap the same club day. */
export function CheckInButton({ goalId, checkedIn, title, className }: { goalId: string; checkedIn: boolean; title?: string; className?: string }) {
  const checkIn = useCheckIn();
  return (
    <button type="button" aria-pressed={checkedIn} disabled={checkIn.isPending}
            aria-label={checkedIn ? `Undo today's check-in${title ? ` for ${title}` : ""}` : `Check in${title ? ` to ${title}` : ""}`}
            onClick={() => checkIn.mutate({ goalId, done: !checkedIn }, {
              onSuccess: () => { if (!checkedIn) { celebrate(); toast.success("Checked in. The duck is proud."); } },
              onError: (e) => toast.error(describeError(e)),
            })}
            className={cn("min-h-11 rounded-lg px-3 text-sm font-medium",
              checkedIn ? "border border-duck text-foreground" : "bg-duck text-on-duck hover:bg-duck-shade", className)}>
      {checkedIn ? <><CheckIcon aria-hidden="true" className="mr-1 inline size-4" />Checked in</> : "Check in"}
    </button>
  );
}
