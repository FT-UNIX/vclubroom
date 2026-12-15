import "server-only";
import { calendarKeys, homeRange } from "@/features/calendar/keys";
import { clubKeys } from "@/features/clubs/keys";
import { goalKeys } from "@/features/goals/keys";
import { MY_CLUBS_KEY } from "@/features/home/keys";
import { membershipKeys } from "@/features/membership/keys";
import { answered, type Prefetch, prefetch } from "./prefetch";

/**
 * PF-1 (#1733): a member's Home, its first screen asked on the server as the member and hydrated, so the first page after
 * logging in (every carried-over account's, after 1.5.0's forced log-in) draws with its data, not a skeleton that cards
 * push down. Each is the key and the call of the hook Home uses. The rest (For you, each club's unread counts) comes in
 * the browser, below the fold. A query that fails, or answers with nothing, is left to the browser (prefetch, answered):
 * never seeded as an empty list, which Home would show as "no clubs yet" and never ask again.
 */
export function homeQueries(now = Date.now()): Prefetch[] {
  const range = homeRange(now);
  return [
    [MY_CLUBS_KEY, async (api) => answered((await api.GET("/api/me/memberships")).data)],                     // Your clubs
    [calendarKeys.campus("mine", range), async (api) =>                                                    // Next up
      answered((await api.GET("/api/calendar", { params: { query: { from: range.from, to: range.to, scope: "mine" } } })).data)],
    [clubKeys.myRequests(), async (api) => answered((await api.GET("/api/me/club-requests")).data)],          // waiting for review
    [membershipKeys.myInvitations, async (api) => answered((await api.GET("/api/me/ownership-invitations")).data)],   // the cards
    [goalKeys.today, async (api) => answered((await api.GET("/api/me/goals/today")).data)],                    // Today
  ];
}

export function memberHome() {
  return prefetch(homeQueries());
}
