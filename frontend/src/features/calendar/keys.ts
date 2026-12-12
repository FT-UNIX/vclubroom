// Query keys only: no React, so the Next.js app's server code can import them (E43-S05, web/server/club.ts).
import type { CalendarRange } from "./api";

export const calendarKeys = {
  event: (eventId: string) => ["event", eventId] as const,
  attendees: (eventId: string) => ["event", eventId, "attendees"] as const,
  all: ["calendar"] as const,
  campus: (scope: "all" | "mine", range: CalendarRange | null) => ["calendar", scope, range] as const,
  club: (clubId: string, range: CalendarRange | null) => ["calendar", "club", clubId, range] as const,
};

const DAY = 86_400_000;

/**
 * The next two months from this hour (UpcomingEvents): rounded, so the query key stays the same while the page is
 * open, and the server's prefetch asks the same key the browser will.
 */
export function upcomingRange(now = Date.now()): CalendarRange {
  const from = new Date(Math.floor(now / 3_600_000) * 3_600_000);
  return { from: from.toISOString(), to: new Date(from.getTime() + 62 * DAY).toISOString() };
}
