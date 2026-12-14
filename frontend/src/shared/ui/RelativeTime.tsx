import { formatDateTime, formatRelative, type DateInput } from "@/shared/lib/dates";

/**
 * PT-28: a relative time ("5 min ago", "yesterday") always carries the absolute one ("Mon 19 Oct, 18:00") in its title
 * and as a machine-readable <time>. The words depend on the clock, so the server's HTML may be a step behind the
 * browser's first render: the element is its own, with suppressHydrationWarning (E43-S06).
 */
export function RelativeTime({ value, className }: { value: DateInput; className?: string }) {
  const at = new Date(value);
  return (
    <time dateTime={at.toISOString()} title={formatDateTime(at)} className={className} suppressHydrationWarning>
      {formatRelative(at)}
    </time>
  );
}
