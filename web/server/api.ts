import "server-only";
import createClient from "openapi-fetch";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { errorMiddleware } from "@/shared/api/client";
import type { paths } from "@/shared/api/schema";
import { visitorHeaders } from "./visitor";

/*
 * The API client for server code (D2), next to the browser's (frontend/src/shared/api/client.ts). It calls the API as
 * the visitor: their cookies, and for a change the XSRF token from their cookie in the header, as Spring Security's
 * double submit expects. It goes through the proxy (API_ORIGIN, http://proxy in compose) so nginx keeps choosing
 * between the Java and Rust backends, path by path.
 *
 * nginx gave this app the visitor's address in X-Forwarded-For. It goes back as CF-Connecting-IP, which nginx trusts
 * from the private network (frontend/nginx/default.conf, real_ip): otherwise every visitor's server-side calls would
 * come from this container's address and share the API's per-address limits (E20-S03).
 *
 * Every call gives up after SERVER_API_TIMEOUT_MS (E43-S20, #828): a page never waits on an API that hangs (a long GC
 * pause, a stuck pool). Without it every page, the shell's /api/me included, sent nothing until nginx gave up, so the
 * whole site froze, the browser's own fallbacks too. What's late is treated as not answered: the page renders and the
 * browser asks (getMe, prefetch). A call's own tighter signal still wins (the shell counts' 300 ms).
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
export const SERVER_API_TIMEOUT_MS = 2_000;

/**
 * fetch, giving up after SERVER_API_TIMEOUT_MS or at the request's own signal, whichever comes first. Giving up aborts
 * the upstream request, so no socket stays open behind it. A timeout of ours logs one line, the path without its query:
 * in a normal run it's a problem to look at (the e2e log gate fails on it). A call's own tighter limit logs nothing.
 */
export async function fetchWithLimit(request: Request): Promise<Response> {
  const limit = AbortSignal.timeout(SERVER_API_TIMEOUT_MS);
  try {
    return await fetch(new Request(request, { signal: AbortSignal.any([request.signal, limit]) }));
  } catch (error) {
    if (limit.aborted && !request.signal.aborted) {
      console.warn(`API timeout: ${request.method} ${new URL(request.url).pathname} after ${SERVER_API_TIMEOUT_MS} ms`);
    }
    throw error;
  }
}

export async function serverApi() {
  // Per request, never prerendered: the visitor's data, and openapi-fetch's request ids (Math.random()) that Next
  // refuses in a prerender
  await connection();
  const [jar, incoming] = await Promise.all([cookies(), headers()]);
  // #1467 (#1188): a router prefetch is the browser getting ahead, not the visitor doing something
  const background = incoming.has("next-router-prefetch") ? { "x-vc-background": "1" } : {};
  const client = createClient<paths>({
    baseUrl: ORIGIN,
    headers: { cookie: jar.toString(), accept: "application/json", ...visitorHeaders(incoming), ...background },
    cache: "no-store",
    fetch: fetchWithLimit,
  });
  client.use({
    onRequest({ request }) {
      const token = jar.get("XSRF-TOKEN")?.value;
      if (token && UNSAFE.has(request.method)) request.headers.set("X-XSRF-TOKEN", token);
      return request;
    },
  }, errorMiddleware);
  return client;
}
