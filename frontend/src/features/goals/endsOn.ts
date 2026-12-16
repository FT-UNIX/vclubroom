import { formatDate, formatDayMonth, lisbonDay, lisbonNoon } from "@/shared/lib/dates";

/** The club day ends at 04:00 Lisbon (U-04), so 01:00 still counts as the evening before. */
const CLUB_DAY_ENDS_HOUR = 4;

/** Today's club day, "2027-01-15": the Lisbon day of four hours ago. */
export function clubToday(now: Date = new Date()): string {
  return lisbonDay(new Date(now.getTime() - CLUB_DAY_ENDS_HOUR * 3_600_000));
}


/** A club day as "Fri 15 Jan" (with the year when it isn't this year's). */
export function formatClubDay(day: string, today: string = clubToday()): string {
  return formatDate(lisbonNoon(day), new Date(lisbonNoon(today)));   // PT-28's one door, against the club's today
}

/** Whole days from one club day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The club day `days` after today, for a challenge's length (counted from its start, today). */
export function clubDayAfter(days: number, today: string = clubToday()): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}


/**
 * GL-1: the last Lisbon day an ended goal can be reopened ("2026-12-10", or a moment the server sends), or null once
 * that day is over (then there's no Reopen and no line).
 */
export function reopenDay(reopenUntil: string | null | undefined, now: Date = new Date()): string | null {
  if (!reopenUntil) return null;
  const day = reopenUntil.length > 10 ? lisbonDay(reopenUntil) : reopenUntil;
  return day < lisbonDay(now) ? null : day;
}

/** "You can reopen it until 10 Dec." */
export function reopenLine(day: string): string {
  return `You can reopen it until ${formatDayMonth(lisbonNoon(day))}.`;
}
