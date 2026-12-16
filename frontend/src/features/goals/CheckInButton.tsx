import { CheckIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { useCheckIn } from "./api";
import { celebrate } from "./celebrate";
import { useQueryClient } from "@tanstack/react-query";
import { isolate } from "@/shared/lib/bidi";
import { goalFailure } from "./goalFailures";

/** One-tap check-in for a challenge (E36-S02), undone with a second tap the same club day. */
export function CheckInButton({ goalId, checkedIn, title, club, className }: { goalId: string; checkedIn: boolean; title?: string; club?: string; className?: string }) {
  const checkIn = useCheckIn();
  const client = useQueryClient();
  return (
    // GP-1 (PT-38): one name, its state in aria-pressed; GP-2 (#1507): busy, not disabled, so focus stays
    <button type="button" aria-pressed={checkedIn} aria-disabled={checkIn.isPending || undefined} aria-busy={checkIn.isPending || undefined}
            // WCAG 2.5.3 (#1459 review): the name starts with the visible words, "Checked in, Read the subject"
            aria-label={checkedIn ? `Checked in${title ? `, ${isolate(title)}` : ""}` : `Check in${title ? ` to ${isolate(title)}` : ""}`}
            onClick={() => { if (!checkIn.isPending) checkIn.mutate({ goalId, done: !checkedIn }, {
              onSuccess: () => { if (!checkedIn) { celebrate(); toast.success("Checked in. The duck is proud."); } },
              onError: goalFailure(client, checkedIn ? "undo the check-in" : "check in", { club }),   // GM-3
            }); }}
            className={cn("min-h-11 rounded-lg px-3 text-sm font-medium",
              checkedIn ? "border border-duck text-foreground" : "bg-duck text-on-duck hover:bg-duck-shade", className)}>
      {checkedIn ? <><CheckIcon aria-hidden="true" className="mr-1 inline size-4" />Checked in</> : "Check in"}
    </button>
  );
}
