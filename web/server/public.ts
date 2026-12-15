import "server-only";
import { dehydrate, type DehydratedState, QueryClient } from "@tanstack/react-query";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import { apiFailure } from "./api-failure";

/*
 * Public data for the public pages (E43-S04, plan D2/D3). The document renders per request for the nonce CSP (D1), so
 * "prerendered" means this: the page's data comes from a copy every visitor shares, fetched without anyone's cookies
 * and kept for a minute ('use cache', the "minutes" profile: fresh for 60 s, refreshed in the background, gone after
 * an hour). The page hands it to the browser's query cache, where the feature's own hooks find it, so the HTML has
 * the content and nothing is fetched twice. An edit that changes these pages asks for fresh data at once
 * (app/public-pages/refresh, called from the frontend's refreshPublicPages), and a release starts a new server.
 * Nothing is fetched at build time: CI has no backend (D2).
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";

/** The tag of every cached public answer: one edit refreshes them all (edits are rare, refetching is cheap). */
export const PUBLIC_TAG = "public";

/*
 * nginx keeps public API answers for 10 s too (frontend/nginx/snippets/backend-rs-public.conf), so a refetch right
 * after an edit could get its old copy and keep it here for a minute. Each refresh starts a new generation: it's
 * part of the cache key here, and of the API address (?_v=…, which the API ignores), so nginx has no copy of it.
 * One counter for the refresh route and the pages, which are separate bundles: hence globalThis.
 */
const store = globalThis as typeof globalThis & { __clubroomPublicGeneration?: number };

/** After an edit (app/public-pages/refresh): the next pages fetch fresh data, past nginx's copy too. */
export function nextGeneration(): void {
  store.__clubroomPublicGeneration = (store.__clubroomPublicGeneration ?? 0) + 1;
}

function withGeneration(path: string, generation: number): string {
  return generation ? `${path}${path.includes("?") ? "&" : "?"}_v=${generation}` : path;
}

/** A query's key and the public API path that answers it. */
export type PublicQuery = readonly [key: readonly unknown[], path: string];

/** What the page gets: the queries' state for the browser, and whether the API answered 404 (the page's notFound). */
export type PublicData = { state: DehydratedState; notFound: boolean };

async function load(queries: readonly PublicQuery[], generation = 0, live = false): Promise<PublicData> {
  const client = new QueryClient();
  let notFound = false;
  await Promise.all(queries.map(async ([key, path]) => {
    const response = await fetch(ORIGIN + withGeneration(path, generation), {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000),   // never a page held by a hung API (#828)
      ...(live ? { cache: "no-store" as const } : {}),                               // G-7 (#1612): /status, never a kept copy
    });
    if (response.status === 404) { notFound = true; return; }
    if (!response.ok) throw new Error(`GET ${path} answered ${response.status}`);   // not cached: the browser asks again
    client.setQueryData(key, await response.json());
  }));
  return { state: dehydrate(client), notFound };
}

async function cached(queries: readonly PublicQuery[], generation: number): Promise<PublicData> {
  "use cache";
  cacheTag(PUBLIC_TAG);
  const data = await load(queries, generation);
  // A club that isn't public (yet) may be approved any minute: its 404 is kept briefly
  cacheLife(data.notFound ? "seconds" : "minutes");
  return data;
}

/**
 * The queries' data from the shared copy. When the API doesn't answer, the page renders without it and the browser
 * fetches, as the SPA does (its loading and error states): null.
 */
export async function publicData(queries: readonly PublicQuery[]): Promise<PublicData | null> {
  await connection();                       // at request time only: the build has no backend (D2)
  try {
    return await cached(queries, store.__clubroomPublicGeneration ?? 0);
  } catch (error) {
    console.error(`Public data for a page: ${apiFailure("public data", error)}; the browser will fetch it`);
    return null;
  }
}

/** The same, fetched for this request only: for /status, which stays live (release-1-5-gaps.md NX-4). */
export async function liveData(queries: readonly PublicQuery[]): Promise<PublicData | null> {
  await connection();
  try {
    return await load(queries, 0, true);
  } catch (error) {
    console.error(`Live data for a page: ${apiFailure("public data", error)}; the browser will fetch it`);
    return null;
  }
}
