import "server-only";
import { dehydrate, type DehydratedState, QueryClient, type QueryKey } from "@tanstack/react-query";
import { serverApi } from "./api";

/*
 * A member page's first queries, asked on the server as the visitor (their cookies, server/api.ts) and handed to the
 * browser's query cache (plan D2): the page renders with its data instead of a spinner. Each query is the feature's
 * own key with the same API call its hook makes, typed by the API schema. A query that fails is left out: the page's
 * hook asks again in the browser and shows its own error, as it did in the single-page app.
 */
export type Api = Awaited<ReturnType<typeof serverApi>>;
export type Prefetch = readonly [QueryKey, (api: Api) => Promise<unknown>];

/**
 * A call's data, or a throw when the API sent none (P1733-1): prefetch() then leaves the query out and the browser asks.
 * Never `?? []`: that seeds a failure as a true empty list, which the page shows as "nothing here" and never refetches.
 */
export function answered<T>(data: T | undefined): T {
  if (data === undefined) throw new Error("no data");                    // left out, never seeded as none
  return data;
}

export async function prefetch(queries: readonly Prefetch[], client = new QueryClient()): Promise<DehydratedState> {
  const api = await serverApi();
  await Promise.all(queries.map(async ([key, load]) => {
    try {
      client.setQueryData(key, await load(api));
    } catch {
      // the browser asks again (see above)
    }
  }));
  return dehydrate(client);
}
