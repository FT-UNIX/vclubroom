import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import type { components } from "@/shared/api/schema";
import { noteSessionPerson } from "@/shared/chat/placeDrafts";

export type Me = components["schemas"]["MeResponse"];

/** EF-1 (#1136): the last person this tab knew, so a deploy's failed /api/me never looks like a logout. */
const KEPT = "clubroom.me";

function kept(): Me | undefined {
  try {
    const text = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(KEPT);
    return text ? (JSON.parse(text) as Me) : undefined;
  } catch {
    return undefined;
  }
}

function keep(me: Me | null) {
  try {
    if (me) sessionStorage.setItem(KEPT, JSON.stringify(me));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // storage full or blocked: the tab just doesn't remember
  }
}

/** Logging out forgets the kept person at once, before /api/me answers 401. */
export function forgetMe() {
  keep(null);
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
  return useQuery({
    queryKey: ["me"],
    queryFn: async (): Promise<Me | null> => {
      try {
        const { data } = await api.GET("/api/me");
        const me = data ?? null;
        keep(me);
        noteSessionPerson(me?.id ?? null);            // SO-1: who this page loaded as, for the drafts' one-time move
        return me;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          keep(null);
          noteSessionPerson(null);
          return null;
        }
        throw error;
      }
    },
    initialData: kept,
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
  const trouble = query.failureCount > 0 && isTransient(query.failureReason ?? query.error);
  const me = query.data;
  const state = me ? "person" as const : me === null ? "loggedOut" as const : trouble || query.isError ? "unknown" as const : "loading" as const;
  return { me: me ?? null, state, trouble, retry: () => void query.refetch() };
}
