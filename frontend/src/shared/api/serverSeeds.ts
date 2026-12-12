import { type DehydratedState, hashKey, type QueryKey, type UseQueryResult } from "@tanstack/react-query";
import { useHydrated } from "@/shared/lib/useHydrated";

/*
 * What the server rendered with, so the browser hydrates with the same (E43 #834). The Next.js app's server seeds some
 * queries (the shell's counts, a page's first data) and renders from them; the browser hydrates parts of the page at
 * different times, and one that hydrated first may have fetched a query (the bell its count) before another reads it.
 * That reader then renders what the server never sent: React's #418, whenever the fetch won. A shell count over its
 * 300 ms limit isn't seeded at all, so the server rendered it as loading.
 *
 * So the queries the shell and the pages share hydrate from these seeds, never the live cache: the server's answer
 * if it had one, else "loading", as the server rendered it. Right after hydrating, the component renders again with
 * the live query. In the SPA, nothing hydrates: the live query from the start.
 */

/** Each query's data as the server sent it, by query hash. Only in the browser: one document, one person. */
const seeds = new Map<string, unknown>();

/** From the app's hydration boundaries: the server's data, recorded before anything below them renders. */
export function recordServerSeeds(state: DehydratedState | null | undefined): void {
  if (typeof window === "undefined" || !state) return;          // the server's module is shared by every request
  for (const query of state.queries) {
    if (query.state.data !== undefined && !seeds.has(query.queryHash)) seeds.set(query.queryHash, query.state.data);
  }
}

/** For tests: forget the seeds between them. */
export function forgetServerSeeds(): void {
  seeds.clear();
}

/**
 * The query as the server rendered it while hydrating, then the live one. On the server it's the live one: the
 * request's own cache, which holds exactly the seeds.
 */
export function useAsServerRendered<R extends Pick<UseQueryResult, "data" | "status" | "isPending" | "isSuccess" | "isError">>(
  result: R, queryKey: QueryKey,
): R {
  const hydrated = useHydrated();
  if (hydrated || typeof window === "undefined") return result;
  const hash = hashKey(queryKey);
  // What pages render from, as the server's render had it: its data, or loading when it had none. (Whether a fetch is
  // under way is left as it is: nothing these queries render shows it.)
  const seeded = seeds.has(hash);
  return { ...result, data: seeded ? seeds.get(hash) : undefined, status: seeded ? "success" : "pending", isPending: !seeded,
           isSuccess: seeded, isError: false, error: null } as R;
}
