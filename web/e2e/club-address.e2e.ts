import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * #821: a club's old address, and its id, answer a real 308 to the address it has now, keeping the rest of the path
 * and the query. The club layout's own redirect (E04-S05) comes after the streamed head, too late for a status, so
 * the proxy sends it: crawlers, link previews and monitoring see the move.
 */

const suffix = Date.now().toString(36);
const club = { id: "", old: "", now: `moved-club-${suffix}` };
let admin: Awaited<ReturnType<typeof adminSession>>;
let visitor: APIRequestContext;

/** The path and query a redirect sends to, whether Location is absolute or not. */
function target(location: string | undefined, baseURL: string): string {
  const url = new URL(location ?? "", baseURL);
  return url.pathname + url.search;
}

test.beforeAll(async ({ baseURL }) => {
  admin = await adminSession(baseURL!);
  visitor = await request.newContext({ baseURL });
  const [category] = await (await visitor.get("/api/public/categories")).json();
  const requested = await admin.send("POST", "/api/clubs", { name: `Moving club ${suffix}`, tagline: "On the move", description: "", category, tags: [] });
  club.id = requested.id;
  club.old = (await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {})).slug;
  await admin.send("PUT", `/api/clubs/${club.id}/slug`, { slug: club.now });
});

test("a club's id answers 308 to its address, before and after the server has seen the club", async ({ baseURL }) => {
  // Not seen yet: the layout redirects, its head rendered before the stream so the status holds
  const first = await admin.api.get(`/c/${club.id}/events`, { maxRedirects: 0 });
  expect(first.status()).toBe(308);
  expect(target(first.headers()["location"], baseURL!)).toBe(`/c/${club.now}/events`);
  expect((await admin.api.get(`/c/${club.now}`, { maxRedirects: 0 })).status()).toBe(200);     // no loop
  // Seen: the proxy answers from what the page learned
  const again = await admin.api.get(`/c/${club.id}`, { maxRedirects: 0 });
  expect(again.status()).toBe(308);
  expect(target(again.headers()["location"], baseURL!)).toBe(`/c/${club.now}`);
});

test("an old address answers 308 with the rest of the path and the query, for members and on the public profile", async ({ baseURL }) => {
  const member = await admin.api.get(`/c/${club.old}/members?tab=all`, { maxRedirects: 0 });
  expect(member.status()).toBe(308);
  expect(target(member.headers()["location"], baseURL!)).toBe(`/c/${club.now}/members?tab=all`);
  const profile = await visitor.get(`/clubs/${club.old}/about`, { maxRedirects: 0 });
  expect(profile.status()).toBe(308);
  expect(target(profile.headers()["location"], baseURL!)).toBe(`/clubs/${club.now}/about`);
  expect((await visitor.get(`/clubs/${club.now}/about`, { maxRedirects: 0 })).status()).toBe(200);
});

test("a visitor on an old member address still goes to log in first, keeping the address asked", async () => {
  const response = await visitor.get(`/c/${club.old}`, { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()["location"]).toContain(`/login?returnTo=${encodeURIComponent(`/c/${club.old}`)}`);
});
