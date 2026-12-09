import "server-only";
import createClient from "openapi-fetch";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { errorMiddleware } from "@/shared/api/client";
import type { paths } from "@/shared/api/schema";

/*
 * The API client for server code (D2), next to the browser's (frontend/src/shared/api/client.ts). It calls the API as
 * the visitor: their cookies, and for a change the XSRF token from their cookie in the header, as Spring Security's
 * double submit expects. It goes through the proxy (API_ORIGIN, http://proxy in compose) so nginx keeps choosing
 * between the Java and Rust backends, path by path.
 *
 * nginx gave this app the visitor's address in X-Forwarded-For. It goes back as CF-Connecting-IP, which nginx trusts
 * from the private network (frontend/nginx/default.conf, real_ip): otherwise every visitor's server-side calls would
 * come from this container's address and share the API's per-address limits (E20-S03).
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function serverApi() {
  // Per request, never prerendered: the visitor's data, and openapi-fetch's request ids (Math.random()) that Next
  // refuses in a prerender
  await connection();
  const [jar, incoming] = await Promise.all([cookies(), headers()]);
  const visitor = incoming.get("x-forwarded-for")?.split(",")[0]?.trim();
  const client = createClient<paths>({
    baseUrl: ORIGIN,
    headers: { cookie: jar.toString(), accept: "application/json", ...(visitor ? { "cf-connecting-ip": visitor } : {}) },
    cache: "no-store",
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
