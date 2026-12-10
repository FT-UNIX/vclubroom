import "server-only";
import { conversationKeys } from "@/features/conversations/keys";
import { notificationKeys } from "@/features/notifications/keys";
import { friendRequestsKey } from "@/shared/api/friendRequestsKey";
import { type Prefetch, prefetch } from "./prefetch";

/** How long a page waits for a count: past it the shell renders without it and the browser asks (E59-S12). */
export const SHELL_COUNT_TIMEOUT_MS = 300;

/** The answer's data, or a throw for prefetch to leave the query out: an error is never seeded as "nothing". */
function ok<T>({ data, error }: { data?: T; error?: unknown }): T {
  if (error !== undefined || data === undefined) throw new Error("shell count unavailable");
  return data;
}

/**
 * The shell's own counts that pages seed too (E59-S12): the friend requests waiting (People, the Messages tab) and the
 * conversations (unread). Asked with ["me"], before anything renders. Otherwise the shell's links render on the server
 * before or after a page's HydrationBoundary has put them in the request's cache, a race between the two, and the
 * browser hydrates them from whichever it has, a mismatch (#418) on about half the fresh loads of People and Messages.
 * The bell's unread count too (#827): no page seeds it, but parts of a page hydrate at different times, so the bell,
 * hydrated first, had fetched it before the notifications page hydrated its "Unread (1)", which the server had sent
 * without a count (#418 on /notifications, right after a notification).
 *
 * Per request only: serverApi() is a new client with this request's cookies and prefetch() a new QueryClient, so one
 * member's counts can't reach another's HTML. A count that fails or takes longer than SHELL_COUNT_TIMEOUT_MS is left
 * out: no badge on the server, the browser's own query fills it in.
 */
const SHELL_COUNTS: Prefetch[] = [
  [friendRequestsKey, async (api) => ok(await api.GET("/api/me/friend-requests", { signal: AbortSignal.timeout(SHELL_COUNT_TIMEOUT_MS) }))],
  [conversationKeys.list, async (api) => ok(await api.GET("/api/conversations", { signal: AbortSignal.timeout(SHELL_COUNT_TIMEOUT_MS) }))],
  [notificationKeys.unreadCount, async (api) =>
    ok(await api.GET("/api/notifications/unread-count", { signal: AbortSignal.timeout(SHELL_COUNT_TIMEOUT_MS) })).count ?? 0],   // as useUnreadCount keeps it
];

export function shellCounts() {
  return prefetch(SHELL_COUNTS);
}
