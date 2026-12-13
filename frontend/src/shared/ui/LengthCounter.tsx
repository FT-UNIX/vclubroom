import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/shared/lib/utils";

/**
 * FM-1 (#1355, PT-31): a long text is never cut silently, typed or pasted. The field takes it all; this counter says
 * how many characters are left from 80 % of the limit, then how many over, with the alert icon, and the form refuses
 * to send with `tooLongLine`.
 */
export function length(text: string) {
  return [...text].length;                       // characters as people count them, not UTF-16 units
}

export function isTooLong(text: string, max: number) {
  return length(text) > max;
}

/** Whether the counter shows: from 80 % of the limit. Fields point aria-describedby at it only then. */
export function counts(text: string, max: number) {
  return length(text) >= max * 0.8;
}

/** The submit error for a text over its limit. */
export function tooLongLine(max: number) {
  return `Use ${max.toLocaleString("en-GB")} characters or fewer.`;
}

const plural = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "character" : "characters"}`;

export function LengthCounter({ id, value, max, className }: { id: string; value: string; max: number; className?: string }) {
  const n = length(value);
  const over = n - max;
  // F1355-2: crossing the limit is said once, politely, with the count at that moment; never on every keystroke
  const [wasOver, setWasOver] = useState(over > 0);
  const [said, setSaid] = useState("");
  if ((over > 0) !== wasOver) {
    setWasOver(over > 0);
    setSaid(over > 0 ? `${plural(over)} over` : "");
  }
  return (
    <>
      <span className="sr-only" aria-live="polite">{said}</span>
      {counts(value, max) && (
        <span id={id} className={cn("inline-flex items-center gap-1 text-xs tabular-nums",
                                    over > 0 ? "font-medium text-destructive-ink" : "text-muted-foreground", className)}>
          {over > 0
            ? <><CircleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />{plural(over)} over</>
            : `${plural(max - n)} left`}
        </span>
      )}
    </>
  );
}
