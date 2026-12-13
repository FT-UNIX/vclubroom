import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * Settings, the developer portal, support and the admin console on the Next.js app (E43-S07): every route answers
 * and renders without an error, the console is admins' only (the page and the API), and the OAuth consent page keeps
 * the CSP's nonce while it shows an app's name, which its developer chose. Named to run after sign-in.e2e.ts: its own
 * logins in the browser don't wait for nginx's 5 a minute, and this file logs one in.
 */

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const member = { username: `e2e-tools-${suffix}`, name: `E2E Tools ${suffix}`, id: "" };
/** An app name a developer could choose, to show it stays text. */
const APP_NAME = `Tools app <img src=x onerror="window.__xss=1"> ${suffix}`;
let memberApi: APIRequestContext;
let ticket = 0;
let clientId = "";

async function signedIn(browser: Browser, api: APIRequestContext): Promise<Page> {
  return (await browser.newContext({ storageState: await api.storageState() })).newPage();
}

/** Console errors and uncaught exceptions on the page (a failed resource load aside). */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  return problems;
}

async function everyRoute(page: Page, paths: string[]) {
  const problems = watch(page);
  for (const path of paths) {
    const response = await page.goto(path, { waitUntil: "networkidle" });       // late hydration errors too
    expect(response?.status(), path).toBe(200);
    await expect(page.locator("main"), path).not.toContainText("Something went wrong");
    expect(problems, path).toEqual([]);
  }
}

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  member.id = (await admin.send("POST", "/api/admin/users", { username: member.username, displayName: member.name, temporaryPassword: PASSWORD })).id;
  const session = await sessionAs(baseURL!, member.username, PASSWORD);
  memberApi = session.api;
  if (!member.id) member.id = (await (await memberApi.get("/api/me")).json()).id;
  ticket = (await session.send("POST", "/api/support/tickets", { type: "QUESTION", title: `Tools question ${suffix}`, description: "From the e2e test." })).number;
  const app = await session.send("POST", "/api/me/apps", { name: APP_NAME, description: "", homepageUrl: "https://example.org",
    redirectUris: ["https://example.org/callback"], confidential: false });
  clientId = app.app.clientId;                                              // { app, clientSecret }
});

test("settings, consent and support answer and render for a member", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  await everyRoute(page, ["/settings", ...["profile", "privacy", "notifications", "appearance", "security", "calendar", "apps", "developer"]
    .map((s) => `/settings/${s}`), "/support", "/support/new", `/support/${ticket}`, `/oauth/consent?client_id=${clientId}&scope=openid&state=s`]);
});

test("each page's first data is in the server's HTML: my requests and one request", async () => {
  expect(await (await memberApi.get("/support")).text()).toContain(`Tools question ${suffix}`);
  expect(await (await memberApi.get(`/support/${ticket}`)).text()).toContain("From the e2e test.");
});

test("the consent page keeps the nonce and shows the app's chosen name as text", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const response = await page.goto(`/oauth/consent?client_id=${clientId}&scope=openid&state=s`, { waitUntil: "networkidle" });
  const policy = response?.headers()["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonce, policy).toBeTruthy();
  expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  // From the parsed page, not the HTML's text: a pattern over tags misses what a browser still runs (any case,
  // odd spacing). A script the policy refused is still in the DOM, so a missing nonce shows here too. The browser
  // hides the nonce attribute once read, so it's the nonce property.
  const scripts = await page.$$eval("script", (all) => all.map((s) => ({ inline: !s.src, nonce: s.nonce || s.getAttribute("nonce") })));
  const inline = scripts.filter((s) => s.inline);
  expect(inline.length, "Next.js streams its data in inline scripts: none means this checks nothing").toBeGreaterThan(0);
  for (const script of inline) expect(script.nonce, "an inline script without the nonce").toBe(nonce);
  await expect(page.getByText(APP_NAME, { exact: false }).first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await page.locator("main img[src='x']").count()).toBe(0);
});

test("the admin console: every page for an admin, a 403 for a member, the API refuses a member too", async ({ browser, baseURL }) => {
  const admin = await adminSession(baseURL!);
  const page = await signedIn(browser, admin.api);
  await everyRoute(page, ["/admin", ...["approvals", "revivals", "clubs", "people", `people/${member.id}/merge`, "campus-groups", "reports",
    "rules", "apps", "community", "community-emoji", "health", "audit", "settings"].map((p) => `/admin/${p}`)]);
  await page.goto(`/admin/people/${member.id}`, { waitUntil: "networkidle" });            // the old person page: to People
  await expect(page).toHaveURL(/\/admin\/people/);
  await page.goto("/admin/users", { waitUntil: "networkidle" });                          // before E34-S06
  await expect(page).toHaveURL(/\/admin\/people/);

  const memberPage = await signedIn(browser, memberApi);
  const refused = await memberPage.goto("/admin/approvals");
  expect(refused?.status()).toBe(403);
  await expect(memberPage).toHaveTitle("No access · Clubroom");                         // not the page's own name
  await expect(memberPage.locator("main")).not.toContainText("Club approvals");
  // The page check is for people: the API is what keeps a member out
  expect((await memberApi.get("/api/admin/clubs?status=PENDING_APPROVAL")).status()).toBe(403);
});

test("a visitor is sent to log in from settings, support, consent and the console", async ({ page }) => {
  for (const path of ["/settings/security", "/support", "/oauth/consent", "/admin"]) {
    const response = await page.request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers()["location"], path).toContain(`/login?returnTo=${encodeURIComponent(path)}`);
  }
});

test("other refusals keep their status while the head streams: no such page, no such public club (#715)", async ({ page }) => {
  // The streamed head starts the response before the layouts run (only a refused admin page waits, proxy.ts), so a
  // refusal's status has to be decided by then: an address no route has, and a club profile the proxy checks first
  for (const path of [`/no-such-page-${suffix}`, `/clubs/no-such-club-${suffix}/about`]) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
});
