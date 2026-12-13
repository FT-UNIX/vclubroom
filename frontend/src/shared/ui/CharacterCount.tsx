import { CircleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

const number = new Intl.NumberFormat("en-GB");

/**
 * A text's length against a server limit (FM-1, #1355): UTF-16 units, as the Java API counts (AuditReasons, @Size).
 * The Rust API counts characters, which is never more, so a text the counter allows is never refused by either; an
 * emoji counts as two until Java is off. Pass it to CharacterCount, counterShown and overLimitError.
 */
export const textLength = (text: string) => text.length;

/** PT-31: the field error for long text that's over its limit ("Use 500 characters or fewer. You're 23 over."). */
export function overLimitError(length: number, limit: number): string | null {
  return length > limit ? `Use ${number.format(limit)} characters or fewer. You're ${number.format(length - limit)} over.` : null;
}

/** Whether the counter shows: from 80% of the limit (from the start under 100). Describe the field by it only then. */
export const counterShown = (length: number, limit: number) => limit < 100 || length >= limit * 0.8;

/**
 * PT-31's counter for long text: nothing until 80% of the limit is used (from the start under 100), then "42 characters
 * left", then "23 characters over" in red with an icon. Typing past the limit is allowed; the form refuses it on submit.
 * Give the field `aria-describedby={id}`. A screen reader hears it only at 20 left, at 0 and on going over.
 */
export function CharacterCount({ id, length, limit, className }: { id: string; length: number; limit: number; className?: string }) {
  const left = limit - length;
  const shown = counterShown(length, limit);
  const stage = left < 0 ? "over" : left === 0 ? "zero" : left <= 20 ? "twenty" : "plenty";
  const [spoken, setSpoken] = useState("");
  const last = useRef(stage);
  useEffect(() => {
    if (stage !== last.current && stage !== "plenty") {
      setSpoken(stage === "over" ? `${number.format(-left)} ${-left === 1 ? "character" : "characters"} over`
        : `${number.format(left)} ${left === 1 ? "character" : "characters"} left`);
    }
    last.current = stage;
  }, [stage, left]);

  return (
    <>
      {shown && (
        <span id={id} className={cn("inline-flex items-center gap-1 text-xs tabular-nums", left < 0 ? "font-medium text-destructive-ink" : "text-muted-foreground", className)}>
          {left < 0 && <CircleAlertIcon aria-hidden="true" className="size-3.5" />}
          {left < 0 ? `${number.format(-left)} ${left === -1 ? "character" : "characters"} over` : `${number.format(left)} ${left === 1 ? "character" : "characters"} left`}
        </span>
      )}
      <span role="status" className="sr-only">{spoken}</span>
    </>
  );
}
