import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Announcement = components["schemas"]["Announcement"];

/**
 * #1236 (announce-1-5.md): the planned switch (cutAt) and the session end 7 days after it (U-219 A), public so the
 * 1.5.0 app can announce them. Asked again every 30 minutes, so a time set during the day shows without a reload.
 */
export function useAnnouncement(): Announcement | null {
  // load-state: an announcement; when it doesn't load there's simply nothing to announce
  const { data } = useQuery({
    queryKey: ["public", "announcement"],
    queryFn: async () => (await api.GET("/api/public/announcement")).data ?? null,
    staleTime: 10 * 60_000,
    refetchInterval: 30 * 60_000,
    retry: false,
  });
  return data ?? null;
}

export const BANNER_AHEAD_MS = 24 * 60 * 60_000;

/** AN-1: from 24 h before the session end until it. */
export function announcesSessionEnd(endAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!endAt) return false;
  const end = new Date(endAt).getTime();
  return !Number.isNaN(end) && now.getTime() < end && now.getTime() >= end - BANNER_AHEAD_MS;
}

const endDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });
const endTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** AN-1's words: "On Tue 12 Jan at 10:00, everyone needs to log in again once. Your messages, clubs and settings stay." */
export function sessionEndLine(endAt: string): string {
  const end = new Date(endAt);
  return `On ${endDay.format(end).replace(",", "")} at ${endTime.format(end)}, everyone needs to log in again once. Your messages, clubs and settings stay.`;
}
