import { useState } from "react";
import { focusFirstInvalid } from "@/shared/lib/focusFirstInvalid";
import { Button } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { useMyStatus, useSaveStatus } from "./api";
import { formatDayLabel } from "@/shared/lib/dates";
import { useDiscardGuard } from "@/shared/ui/discardGuard";

const ZONE = "Europe/Lisbon";
const DAY = 86_400_000;

/** A Lisbon calendar day as yyyy-mm-dd. */
export function lisbonDay(at: Date): string {
  return at.toLocaleDateString("en-CA", { timeZone: ZONE });
}

/**
 * Busy until a chosen day (FC-2) ends at 04:00 Lisbon time the night after it, when the campus day ends (U-04). The
 * instant is found from Lisbon's offset on that night, so summer and winter time both come out right.
 */
export function endOfBusyDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y!, m! - 1, d! + 1, 4, 0, 0);
  const shown = new Date(guess).toLocaleString("en-US", { timeZone: ZONE, hour12: false, hour: "2-digit" });
  const offsetHours = (Number(shown) % 24) - 4;               // Lisbon is UTC+0 or UTC+1
  return new Date(guess - offsetHours * 3_600_000).toISOString();
}

/** "Choose a date…" (FC-2, #1190): Busy for days, up to 14, ending at 04:00 that night. */
export function BusyDateDialog({ open, onClose, now = new Date() }: { open: boolean; onClose: () => void; now?: Date }) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  const min = lisbonDay(now);
  const max = lisbonDay(new Date(now.getTime() + 14 * DAY));
  const [day, setDay] = useState(() => lisbonDay(new Date(now.getTime() + DAY)));
  const [firstDay] = useState(day);
  // PT-33 (#1638): a picked date isn't dropped without asking
  const guard = useDiscardGuard({ changed: day !== firstDay, line: "The date you picked won't be saved.", close: onClose });
  const valid = day >= min && day <= max;
  const [tried, setTried] = useState(false);        // PH-2 (PT-30): the error shows once Be Busy is pressed

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setTried(true);
    if (!valid) { focusFirstInvalid(event.currentTarget); return; }   // IV6-3 (#1384)
    save.mutate({ mode: "BUSY", text: status?.text, emoji: status?.emoji, expiresAt: status?.expiresAt, busyUntil: endOfBusyDay(day) }, {
      onSuccess: onClose,
      onError: (e) => toastError(e, "turn on Busy"),             // MG-1: in our words, never the server's
    });
  }

  return (
    <>
    <Dialog open={open} onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Busy until…</DialogTitle>
          <DialogDescription>Up to 14 days. Busy ends at 04:00 the night after the day you pick.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field>
            <FieldLabel htmlFor="busy-until">Last busy day</FieldLabel>
            <Input id="busy-until" type="date" min={min} max={max} value={day} aria-invalid={(tried && !valid) || undefined} onChange={(e) => setDay(e.target.value)} />
          </Field>
          {/* PH-1: PT-28's date, "Sun 27 Dec" */}
          {tried && !valid && <p role="alert" className="text-sm text-destructive-ink">Pick a day from today to {formatDayLabel(`${max}T12:00:00Z`, now)}.</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
            <Button type="submit" busy={save.isPending}>Be Busy</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {guard.confirm}
    </>
  );
}
