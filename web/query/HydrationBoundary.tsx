"use client";
import { type DehydratedState, HydrationBoundary as QueryHydrationBoundary, hydrate, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { recordServerSeeds } from "@/shared/api/serverSeeds";

/**
 * A page's server data (D2), seeded the same way on the server and in the browser (E43-S06).
 *
 * TanStack's boundary puts a query the cache doesn't have yet into it at once, but one the cache already has only in
 * an effect. The app shell reads some of the pages' queries (the unread messages, friend requests waiting), so it can
 * create one first: on the server when the page's part streams in after the shell, in the browser when it hydrates
 * after it. That side then renders the page's skeleton and the other its data, a hydration mismatch (#418). A query
 * that has no data yet has nothing to protect: it takes the server's at once, here, and the rest goes to TanStack.
 */
export function HydrationBoundary({ state, children }: { state?: DehydratedState | null; children?: ReactNode }) {
  const client = useQueryClient();
  useMemo(() => {
    recordServerSeeds(state);                              // what the server rendered with, before the cache moves on (#834)
    const cache = client.getQueryCache();
    const empty = (state?.queries ?? []).filter((q) => q.state.data !== undefined && cache.get(q.queryHash)?.state.data === undefined && cache.get(q.queryHash));
    if (empty.length > 0) hydrate(client, { queries: empty, mutations: [] });
  }, [client, state]);
  return <QueryHydrationBoundary state={state}>{children}</QueryHydrationBoundary>;
}
