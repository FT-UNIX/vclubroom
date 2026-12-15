import { formatDayLabel, lisbonDay } from "@/shared/lib/dates";

/**
 * Admin › All clubs' "Until …" beside Restore (#1206): "Until today", "Until tomorrow", else the day ("Until Thu 3 Dec").
 * F371-1: mid-sentence, "today" and "tomorrow" are lower case; a weekday or a date keeps its capital. Tomorrow is
 * worked out here: formatDayLabel is for days gone by and never says it.
 */
export function untilText(at: Date, now: Date = new Date()): string {
  const day = lisbonDay(at);
  const [y, m, d] = lisbonDay(now).split("-").map(Number);
  if (day === new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10)) return "Until tomorrow";
  const label = formatDayLabel(at, now);
  return `Until ${label === "Today" ? "today" : label}`;   // rtl-ok: a fixed date label, never a name
}
