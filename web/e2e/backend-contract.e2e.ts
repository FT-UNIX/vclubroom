import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * What the Next.js server assumes about the API (E43-S18, #826), checked through the proxy as the app meets it. The
 * Rust services take Java's endpoints over one by one (E61) and the app must not notice; the Rust side checks the
 * same in its contract harness (#596, #597). Each test names the server code that relies on it.
 */
test.describe.configure({ mode: "serial" });

const suffix = Date.now().toString(36);
const PASSWORD = "Contract-e2e-1";
const person = { username: `contract${suffix}`, name: "Contract Check", id: "" };
const club = { id: "", slug: "", name: `E2E Contract ${suffix}` };
let admin: Awaited<ReturnType<typeof adminSession>>;
let member: APIRequestContext;
let memberSend: Awaited<ReturnType<typeof sessionAs>>["send"];
let visitor: APIRequestContext;

const cookie = async (context: APIRequestContext, name: string) => (await context.storageState()).cookies.find((c) => c.name === name);

test.beforeAll(async ({ baseURL }) => {
  admin = await adminSession(baseURL!);
  visitor = await request.newContext({ baseURL });
  person.id = (await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD })).id;
  ({ api: member, send: memberSend } = await sessionAs(baseURL!, person.username, PASSWORD));
  const [category] = await (await visitor.get("/api/public/categories")).json();
  club.id = (await admin.send("POST", "/api/clubs", { name: club.name, category })).id;
  club.slug = (await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {})).slug;
});

test.afterAll(async () => {
  await Promise.all([member?.dispose(), visitor?.dispose()]);                // not the admin's: later suites share it
});

test("(a) logging in sets the SESSION cookie, and members' pages are let through by it (proxy.ts, member-areas.ts)", async ({ baseURL }) => {
  const session = await cookie(member, "SESSION");
  expect(session, "a login's session cookie is named SESSION").toBeTruthy();
  expect(session!.httpOnly).toBe(true);
  expect(session!.path).toBe("/");

  const away = await visitor.get("/calendar", { maxRedirects: 0 });
  expect([307, 308]).toContain(away.status());
  expect(away.headers().location).toMatch(/\/login\b/);
  expect((await member.get("/calendar", { maxRedirects: 0 })).status()).toBe(200);

  // The proxy looks for the name alone: a session under any other name is no session
  const renamed = await request.newContext({ baseURL, extraHTTPHeaders: { cookie: `SESSIONID=${session!.value}` } });
  expect((await renamed.get("/calendar", { maxRedirects: 0 })).status()).not.toBe(200);
  await renamed.dispose();
});

test("(b) /api/me answers 401 logged out, and says whether someone is an admin (session.ts, admin-check.ts)", async () => {
  expect((await visitor.get("/api/me")).status()).toBe(401);
  const me = await (await member.get("/api/me")).json();
  expect(me.id).toBe(person.id);
  expect(me.admin).toBe(false);
  expect((await (await admin.api.get("/api/me")).json()).admin).toBe(true);
  // What the server makes of it: the console refuses a member with a real 403, and lets the admin in
  expect((await member.get("/admin", { maxRedirects: 0 })).status()).toBe(403);
  expect((await admin.api.get("/admin", { maxRedirects: 0 })).status()).toBe(200);
});

test("(c) a club is found by its address or its id, and gives its address (club.ts, club-exists.ts)", async () => {
  const bySlug = await member.get(`/api/clubs/${club.slug}`);
  const byId = await member.get(`/api/clubs/${club.id}`);
  expect(bySlug.status()).toBe(200);
  expect(byId.status()).toBe(200);
  const [a, b] = [await bySlug.json(), await byId.json()];
  expect(a.id).toBe(club.id);
  expect(b.id).toBe(club.id);
  expect(a.slug).toBe(club.slug);
  expect(b.slug).toBe(club.slug);

  // The public API: a public club with its address and id; anything else a 404, never a 403 (public.ts, club-exists.ts)
  const open = await (await visitor.get(`/api/public/clubs/${club.slug}`)).json();
  expect(open.slug).toBe(club.slug);
  expect(open.clubId).toBe(club.id);
  expect((await visitor.get(`/api/public/clubs/no-such-club-${suffix}`)).status()).toBe(404);
  expect((await visitor.get(`/clubs/no-such-club-${suffix}/about`)).status()).toBe(404);
});

test("a club that isn't public yet answers 404 at /api/public/clubs/{slug}, and on its page (club-exists.ts, public.ts)", async () => {
  const pending = { name: `E2E Contract pending ${suffix}`, id: "", slug: "" };
  const [category] = await (await visitor.get("/api/public/categories")).json();
  // Requested by this run's own member, never left pending in the admin's name: a founder may have only so many waiting,
  // and the other suites' clubs are the admin's
  pending.id = (await memberSend("POST", "/api/clubs", { name: pending.name, category })).id;     // requested, not approved
  const own = await (await member.get(`/api/clubs/${pending.id}`)).json();                       // its founder sees it
  pending.slug = own.slug;
  expect(pending.slug, "a requested club has its address already").toBeTruthy();
  expect(own.status).toBe("PENDING_APPROVAL");

  const answer = await visitor.get(`/api/public/clubs/${pending.slug}`);
  expect(answer.status(), "404, never 403: the address doesn't give away that a club is there").toBe(404);
  expect((await visitor.get(`/clubs/${pending.slug}/about`)).status()).toBe(404);
});

test("(d) /api/auth/csrf sets XSRF-TOKEN, and a change needs it back in X-XSRF-TOKEN, on Java and Rust alike (api.ts)", async ({ baseURL }) => {
  const fresh = await request.newContext({ baseURL });
  await fresh.get("/api/auth/csrf");
  const token = await cookie(fresh, "XSRF-TOKEN");
  expect(token?.value, "the XSRF-TOKEN cookie").toBeTruthy();
  expect(token!.httpOnly, "the browser's script reads it").toBe(false);
  await fresh.dispose();

  const xsrf = (await cookie(member, "XSRF-TOKEN"))!.value;
  // Rust (/api/me/status) and Java (/api/me/friend-requests) both refuse a change without the token
  expect((await member.put("/api/me/status", { data: { mode: "AUTO" } })).status()).toBe(403);
  expect((await member.post("/api/me/friend-requests", { data: { userId: person.id } })).status()).toBe(403);
  expect((await member.put("/api/me/status", { data: { mode: "AUTO" }, headers: { "X-XSRF-TOKEN": xsrf } })).ok()).toBe(true);
});

test("(e) nginx drops X-Vc-* headers a caller sends: nobody claims to be someone else to the Rust services", async () => {
  const forged = { "X-Vc-Auth": "session", "X-Vc-User-Id": person.id, "X-Vc-Admin": "true", "X-Vc-Proxy-Secret": "not-the-proxy-secret" };
  expect((await visitor.get("/api/v2-probe/caller", { headers: forged })).status()).toBe(401);
  const adminId = (await (await admin.api.get("/api/me")).json()).id;
  const caller = await (await member.get("/api/v2-probe/caller", { headers: { ...forged, "X-Vc-User-Id": adminId } })).json();
  expect(caller.userId).toBe(person.id);
});
