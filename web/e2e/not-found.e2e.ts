import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * E43-S20 (#828): an address with nothing there, in every area. Members' pages answer 200 with the area's own "not
 * found": they're private and noindex, and what a member sees is that page, so they don't wait for the server to
 * check first (a blocking head costs every page). The tab says what happened. Real 404s stay where a crawler or a
 * link checker looks: unknown routes, and the public pages (backend-contract.e2e.ts, public-pages.e2e.ts).
 */
test.describe.configure({ mode: "serial" });

const suffix = Date.now().toString(36);
const PASSWORD = "Notfound-e2e-1";
const NO_ID = "00000000-0000-4000-8000-000000000000";
let member: APIRequestContext;

/** [address, what the page says, the tab's title] */
const MISSING: [string, string, string][] = [
  [`/c/no-club-${suffix}`, "This page isn't available.", "Page isn't available · Clubroom"],
  [`/c/no-club-${suffix}/members`, "This page isn't available.", "Page isn't available · Clubroom"],
  // PF-1 (#1630, NX-3): one line for unknown, deleted and merged-away people, never confirming who exists
  [`/u/no-one-${suffix}`, "This profile isn't available.", "Profile isn't available · Clubroom"],
  [`/u/no-one-${suffix}/followers`, "This profile isn't available.", "Profile isn't available · Clubroom"],
  [`/posts/${NO_ID}`, "Post not found", "Post not found · Clubroom"],
  [`/events/${NO_ID}`, "Event not found", "Event not found · Clubroom"],
  [`/messages/${NO_ID}`, "Conversation not found", "Conversation not found · Messages · Clubroom"],
  ["/support/999999", "This request isn't available.", "Request isn't available · Clubroom"],
  ["/invite/no-such-token", "Invite link not found", "Invite link not found · Clubroom"],
  [`/community/posts/${NO_ID}`, "Post not found", "Post not found · Clubroom"],
];

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  await admin.send("POST", "/api/admin/users", { username: `notfound${suffix}`, displayName: "Not Found", temporaryPassword: PASSWORD });
  member = (await sessionAs(baseURL!, `notfound${suffix}`, PASSWORD)).api;
});

test.afterAll(async () => {
  await member?.dispose();
});

test("each area says when nothing is there, and the tab says so too", async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: await member.storageState() })).newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    // The API's own 404s for the missing thing are the point here; anything else in the console isn't
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  for (const [path, says, title] of MISSING) {
    const response = await page.goto(path, { waitUntil: "networkidle" });
    expect(response?.status(), path).toBe(200);
    await expect(page.getByRole("main").getByText(says, { exact: true }).first(), path).toBeVisible();
    await expect(page, path).toHaveTitle(title);
    expect(problems, path).toEqual([]);
  }
});

test("members' pages are never indexed, their not found ones included", async () => {
  for (const path of ["/calendar", `/c/no-club-${suffix}`, "/support/999999"]) {
    const html = await (await member.get(path)).text();
    expect(html, path).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  }
});

test("an address that isn't a page at all is a real 404; under members' areas, a visitor logs in first", async ({ baseURL }) => {
  const visitor = await request.newContext({ baseURL });
  for (const [context, path] of [[member, `/no-such-page-${suffix}`], [visitor, `/no-such-page-${suffix}`], [member, "/settings/no-such-section"]] as const) {
    const response = await context.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
    expect(await response.text(), path).toMatch(/This page isn(?:'|&#x27;|&#39;)t available\./);   // the raw HTML escapes the apostrophe
  }
  const away = await visitor.get("/settings/no-such-section", { maxRedirects: 0 });
  expect([307, 308]).toContain(away.status());                                // what's there is only shown once logged in
  expect(away.headers().location).toMatch(/\/login\b/);
  await visitor.dispose();
});
