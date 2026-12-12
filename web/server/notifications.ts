import "server-only";
import { notificationKeys } from "@/features/notifications/keys";
import { type Prefetch, prefetch } from "./prefetch";

/**
 * The notifications page's first list, asked on the server as the visitor and hydrated (D2, #827). The bell asks for the
 * same list for its menu as soon as it hydrates, and the page hydrates after it: left to the browser, the page found
 * the bell's answer in the cache and rendered a list the server hadn't sent (#418, right after a notification).
 * The "All" tab, newest first: an infinite query's first page, as useNotifications keeps it.
 */
const QUERIES: Prefetch[] = [
  [notificationKeys.list(false), async (api) => {
    const { data } = await api.GET("/api/notifications", { params: { query: { unreadOnly: false, limit: 20 } } });
    if (data === undefined) throw new Error("notifications unavailable");     // left out, never seeded as none
    return { pages: [data], pageParams: [undefined] };
  }],
];

export function notificationsPage() {
  return prefetch(QUERIES);
}
