import "server-only";
import { QueryClient } from "@tanstack/react-query";
import { calendarKeys } from "@/features/calendar/keys";
import type { components } from "@/shared/api/schema";
import { clubKeys } from "@/features/clubs/keys";
import { serverApi } from "./api";
import { answered, type Prefetch, prefetch } from "./prefetch";

type ClubEvent = components["schemas"]["EventView"];
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PF-2 (#1734): an event page's data, asked on the server as the visitor: the event with its answer counts, then its
 * club (an archived club closes answers, EV-1) and who's coming. Event links are the most shared ones, so this is often
 * a visit's first page. An event the API refuses (not found, no access) seeds nothing: the page says so in the browser,
 * as before.
 */
export async function eventPage(eventId: string) {
  if (!ID.test(eventId)) return null;
  const client = new QueryClient();
  let event: ClubEvent | undefined;
  try {
    event = (await (await serverApi()).GET("/api/events/{eventId}", { params: { path: { eventId } } })).data as ClubEvent | undefined;
  } catch {
    return null;
  }
  if (!event) return null;
  client.setQueryData(calendarKeys.event(eventId), event);
  const slug = event.clubSlug ?? "";
  const queries: Prefetch[] = [
    [calendarKeys.attendees(eventId), async (api) =>
      answered((await api.GET("/api/events/{eventId}/attendees", { params: { path: { eventId } } })).data)],
  ];
  if (slug) queries.push([clubKeys.detail(slug), async (api) => answered((await api.GET("/api/clubs/{idOrSlug}", { params: { path: { idOrSlug: slug } } })).data)]);
  return prefetch(queries, client);
}
