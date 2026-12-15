import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { clearSessionEnded, markSessionEnded, noteFreshEndedByUpdate } from "@/shared/lib/sessionEnded";
import { forgetKeptMe, keepMe, keptMe } from "@/shared/lib/sessionTabs";
import type { components } from "@/shared/api/schema";

export type Me = components["schemas"]["MeResponse"];

/** Logging out forgets the kept person at once, before /api/me answers 401. */
export function forgetMe() {
  forgetKeptMe();
}

/** No answer, a 5xx, a timeout or a 429: the server is busy or restarting, not saying who we are. */
export function isTransient(error: unknown): boolean {
  if (error instanceof ApiError) return error.status >= 500 || error.status === 429 || error.status === 408;
  return error instanceof TypeError || (error instanceof Error && error.name === "NetworkError");
}

/**
 * Who am I: a person, null (logged out, only ever from a 401), or unknown. Unknown keeps the last known person
 * (this tab's, across reloads) and asks again with backoff, 1 s doubling to 30 s with jitter, until the server answers.
 * See `useWhoAmI` for the three states.
 */
export function useMe() {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["me"],
    queryFn: async (): Promise<Me | null> => {
      try {
        const { data } = await api.GET("/api/me");
        const me = data ?? null;
        // F351-5: logged in again (here or in another tab, which shares the cookie): this tab's banner goes
        if (data) clearSessionEnded();
        keepMe(me);
        return me;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          forgetKeptMe();                                                // a reload after the end starts logged out
          // EF-1 (#1221): the person known in this tab stays (no jump to Log in) and the shell says the session ended.
          // Known means the server said so in this tab (dataUpdatedAt): the kept person is only a guess, and a guess the
          // server answers 401 to goes to Log in, as before (#1136)
          const state = client.getQueryState<Me | null>(["me"]);
          const known = state?.dataUpdatedAt ? state.data : undefined;
          // SWW-2, SWW-3 (#1611): the 1.5.0 cut ended it: the banner and Log in say so, for an open tab or a fresh visit
          const byUpdate = error.code === "SESSION_ENDED_BY_UPDATE";
          if (known) { markSessionEnded(byUpdate ? "update" : null); return known; }
          if (byUpdate) noteFreshEndedByUpdate();
          return null;
        }
        throw error;
      }
    },
    initialData: () => keptMe() as Me | undefined,
    initialDataUpdatedAt: 0,                                         // kept is a guess: ask the server straight away
    staleTime: 5 * 60_000,
    retry: (_failures, error) => isTransient(error),
    retryDelay: (failures) => Math.min(30_000, 1000 * 2 ** failures) * (0.5 + Math.random()),
  });
}

/**
 * EF-1: "person" (maybe the kept one while the server is away: `trouble` says so), "loggedOut" (a 401), "loading" (the
 * first answer, nothing kept), or "unknown" (no answer yet and nothing kept: never treat it as logged out).
 */
export function useWhoAmI() {
  const query = useMe();
  const reason = query.failureReason ?? query.error;
  const trouble = query.failureCount > 0 && isTransient(reason);
  // F432-2: a 503 is the server saying it's being updated
  const updating = trouble && reason instanceof ApiError && reason.status === 503;
  const me = query.data;
  const state = me ? "person" as const : me === null ? "loggedOut" as const : trouble || query.isError ? "unknown" as const : "loading" as const;
  return { me: me ?? null, state, trouble, updating, retry: () => void query.refetch() };
}
