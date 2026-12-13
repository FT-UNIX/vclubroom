import { cn } from "@/shared/lib/utils";

/**
 * FM-1 (#1355, PT-31): a long text is never cut silently, typed or pasted. The field takes it all; this counter shows
 * from 90 % of the limit, and in red how far over it is, and the form refuses to send with `tooLongLine`.
 */
export function length(text: string) {
  return [...text].length;                       // characters as people count them, not UTF-16 units
}

export function isTooLong(text: string, max: number) {
  return length(text) > max;
}

/** Whether the counter shows: from 90 % of the limit. Fields point aria-describedby at it only then. */
export function counts(text: string, max: number) {
  return length(text) >= max * 0.9;
}

/** The submit error for a text over its limit. */
export function tooLongLine(max: number) {
  return `Use ${max} characters or fewer.`;
}

export function LengthCounter({ id, value, max, className }: { id: string; value: string; max: number; className?: string }) {
  const n = length(value);
  const over = n - max;
  if (!counts(value, max)) return null;
  return (
    <span id={id} className={cn("text-xs tabular-nums", over > 0 ? "font-medium text-destructive-ink" : "text-muted-foreground", className)}>
      {over > 0 ? `${over} ${over === 1 ? "character" : "characters"} over` : `${n} / ${max}`}
    </span>
  );
}
