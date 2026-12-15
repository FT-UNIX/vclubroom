import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { calendarKeys } from "./keys";

export type ClubEvent = components["schemas"]["EventView"];
export type ScheduleEventInput = components["schemas"]["ScheduleEventRequest"];
export type EditEventInput = components["schemas"]["EditEventRequest"];
export type CalendarItem = components["schemas"]["CalendarItem"];
export type RsvpStatus = NonNullable<ClubEvent["myRsvp"]>;
export type CalendarRange = { from: string; to: string };

/** Query keys of this feature (08-frontend §5.1): every calendar view lives under ["calendar"]. */

/** The campus calendar for the visible range; the previous range stays on screen while the next one loads. */
export function useCampusCalendar(scope: "all" | "mine", range: CalendarRange | null) {
  return useQuery({
    queryKey: calendarKeys.campus(scope, range),
    queryFn: async () => (await api.GET("/api/calendar", { params: { query: { from: range!.from, to: range!.to, scope } } })).data ?? [],
    enabled: range !== null,
    placeholderData: keepPreviousData,
  });
}

/**
 * The next events from `after` (default now), however far away (#1180, QS-2 to QS-4): what to say when a window is
 * empty ("Nothing in the next two weeks. Next: Robot night, Mon 14 Sep."). A club's, or the campus's (mine or all).
 */
export function useNextEvents(where: { clubId: string } | { scope: "all" | "mine" }, { after, limit = 1, enabled = true }: { after?: string; limit?: number; enabled?: boolean } = {}) {
  const club = "clubId" in where ? where.clubId : null;
  return useQuery({
    queryKey: [...calendarKeys.all, "next", club ?? ("scope" in where ? where.scope : ""), after ?? "now", limit],
    queryFn: async () => (club
      ? await api.GET("/api/clubs/{clubId}/events/next", { params: { path: { clubId: club }, query: { after, limit } } })
      : await api.GET("/api/calendar/next", { params: { query: { after, limit, scope: "scope" in where ? where.scope : "mine" } } })
    ).data ?? [],
    enabled: enabled && (club === null || !!club),
  });
}

export function useClubCalendar(clubId: string, range: CalendarRange | null) {
  return useQuery({
    queryKey: calendarKeys.club(clubId, range),
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/events", {
      params: { path: { clubId }, query: { from: range!.from, to: range!.to } },
    })).data ?? [],
    enabled: !!clubId && range !== null,
    placeholderData: keepPreviousData,
  });
}

/** After any change to an event (or an answer), its page shows the answer and every calendar asks again. */
function eventChanged(queryClient: QueryClient, event: ClubEvent) {
  queryClient.setQueryData(calendarKeys.event(event.id ?? ""), event);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: calendarKeys.attendees(event.id ?? "") }),
    queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
  ]);
}

export function useEvent(eventId: string) {
  return useQuery({
    queryKey: calendarKeys.event(eventId),
    queryFn: async () => (await api.GET("/api/events/{eventId}", { params: { path: { eventId } } })).data as ClubEvent,
  });
}

/** Going and interested people, by name (readers of the event's space). */
export function useAttendees(eventId: string) {
  return useQuery({
    queryKey: calendarKeys.attendees(eventId),
    queryFn: async () => (await api.GET("/api/events/{eventId}/attendees", { params: { path: { eventId } } })).data ?? [],
  });
}

/** Answer (a status), or take the answer back (null). The server returns the event with its new counts. */
export function useRsvp(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (status: RsvpStatus | null) => {
      const { data, error } = status
        ? await api.PUT("/api/events/{eventId}/rsvp", { params: { path: { eventId } }, body: { status } })
        : await api.DELETE("/api/events/{eventId}/rsvp", { params: { path: { eventId } } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save your answer.");   // E47-S06
      return data as ClubEvent;
    },
    onSuccess: (event) => eventChanged(queryClient, event),
    // EA-1: a refused answer means the event changed (closed, deleted, not mine any more): show its latest state
    // (F393-1: the event's own key is outside "calendar", so it's refreshed by name)
    onError: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: calendarKeys.all }),
      queryClient.invalidateQueries({ queryKey: calendarKeys.event(eventId) }),
    ]),
  });
}

export function useScheduleEvent(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: ScheduleEventInput) =>
      (await api.POST("/api/clubs/{clubId}/events", { params: { path: { clubId } }, body })).data as ClubEvent,
    onSuccess: (event) => eventChanged(queryClient, event),
  });
}

export function useEditEvent(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: EditEventInput) =>
      (await api.PATCH("/api/events/{eventId}", { params: { path: { eventId } }, body })).data as ClubEvent,
    onSuccess: (event) => eventChanged(queryClient, event),
  });
}

export function useCancelEvent(eventId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (reason: string) =>
      (await api.POST("/api/events/{eventId}/cancel", { params: { path: { eventId } }, body: { reason: reason || undefined } })).data as ClubEvent,
    onSuccess: (event) => eventChanged(queryClient, event),
    // P1432-1 (#1432): someone else cancelled it first: the page catches up, so it shows what's true
    onError: (error) => {
      if (error instanceof ApiError && error.code === "EVENT_CANCELLED") {
        void queryClient.invalidateQueries({ queryKey: calendarKeys.event(eventId) });
        void queryClient.invalidateQueries({ queryKey: calendarKeys.all });
      }
    },
  });
}

export type CalendarFeed = components["schemas"]["CalendarFeedResponse"];

/** My calendar feed (E11-S05), outside ["calendar"]: refreshing the calendars needn't ask about it again. */
export const feedKeys = { mine: ["calendar-feed"] as const };

/** Whether I have a feed, and since when; its URL is never shown again after it was made. */
export function useCalendarFeed() {
  return useQuery({
    queryKey: feedKeys.mine,
    queryFn: async () => (await api.GET("/api/me/calendar-feed")).data ?? {},
  });
}

/** A new secret URL; an older one stops working. The answer is the only time the URL is seen. */
export function useNewCalendarFeed() {
  const queryClient = useQueryClient();
  return useMutation({
    // SD-2 (#1188): showing the link asks to confirm it's you when the last sign-in is over 10 minutes old
    mutationFn: () => confirmed(async () => (await api.POST("/api/me/calendar-feed")).data as CalendarFeed,
      { form: "calendar-link", action: "Get the link" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feedKeys.mine }),
  });
}

export function useTurnOffCalendarFeed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/me/calendar-feed");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: feedKeys.mine }),
  });
}

export { calendarKeys } from "./keys";
