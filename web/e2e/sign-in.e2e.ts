import { type Browser, type BrowserContextOptions, expect, type Page, test } from "@playwright/test";
import { adminSession, sessionAs, totp } from "./session";

/**
 * Signing in on the Next.js app (E43-S03): the redirect for a page that needs it, the password, a second factor, the
 * hand-off to 42, the shell rendered logged in by the server, and a live notification. The people are made through the
 * API first, as the bootstrap admin, with a unique suffix, so it can run again on the same database.
 *
 * nginx allows 5 logins a minute per address (frontend/nginx/default.conf): the suite logs in 5 times, reusing Alice's
 * browser session after the first test. Wait a minute between runs.
 */

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const alice = { username: `e2e-alice-${suffix}`, name: `E2E Alice ${suffix}`, id: "" };
const bob = { username: `e2e-bob-${suffix}`, name: `E2E Bob ${suffix}`, id: "" };
const carol = { username: `e2e-carol-${suffix}`, name: `E2E Carol ${suffix}`, id: "", secret: "", usedStep: 0 };

let aliceSession: BrowserContextOptions["storageState"];

/** A page logged in as Alice: the first test's session, else through the login form. */
async function asAlice(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ storageState: aliceSession })).newPage();
  if (!aliceSession) {
    await page.goto("/login");
    await passwordLogin(page, alice.username);
    await expect(page).toHaveURL(/\/$/);
    aliceSession = await page.context().storageState();
  }
  return page;
}

async function passwordLogin(page: Page, username: string) {
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in with password" }).click();
}

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  for (const person of [alice, bob, carol]) {
    const created = await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
    person.id = created.id;
  }
  // Carol has an authenticator: set up and confirmed through the API, as the Security settings do
  const asCarol = await sessionAs(baseURL!, carol.username, PASSWORD);
  carol.secret = (await asCarol.send("POST", "/api/me/two-factor", { password: PASSWORD })).secret;
  carol.usedStep = Math.floor(Date.now() / 30_000);
  await asCarol.send("POST", "/api/me/two-factor/confirm", { code: totp(carol.secret) });
});

test("a logged-out visitor is sent to log in by the server, and comes back to the page", async ({ page }) => {
  const response = await page.request.get("/notifications", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()["location"]).toContain("/login?returnTo=%2Fnotifications");

  await page.goto("/notifications");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fnotifications$/);
  await passwordLogin(page, alice.username);
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
  aliceSession = await page.context().storageState();
});

test("the server renders the top bar logged in: no Log in button on the first paint", async ({ browser }) => {
  const page = await asAlice(browser);
  const html = await (await page.request.get("/notifications")).text();      // the page's cookies, no JavaScript
  expect(html).toContain('aria-label="Account menu');
  expect(html).not.toMatch(/>Log in</);
});

test("a person with an authenticator gives its code after the password", async ({ page }) => {
  await page.goto("/login");
  await passwordLogin(page, carol.username);
  await expect(page).toHaveURL(/\/login\/two-factor/);
  // A code from a later 30 s window: the one that confirmed the setup can't be used twice
  const wait = (carol.usedStep + 1) * 30_000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait + 500);
  await page.locator("#second-factor").fill(totp(carol.secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: /^Account menu/ })).toBeVisible();
});

test("Log in with 42 leaves for the backend's OAuth flow with a full page load", async ({ page }) => {
  await page.goto("/login");
  const leaving = page.waitForRequest((req) => new URL(req.url()).pathname === "/oauth2/authorization/fortytwo" && req.isNavigationRequest());
  await page.route(/api\.intra\.42\.fr/, (route) => route.abort());          // no 42 account here: stop at the hand-off
  await page.getByRole("button", { name: /Log in with 42/ }).click();
  await leaving;
});

test("a notification arrives live, without a reload", async ({ browser, baseURL }) => {
  const page = await asAlice(browser);
  await page.goto("/");
  const bell = page.getByRole("button", { name: /^Notifications/ });
  await expect(bell).toHaveAccessibleName("Notifications");

  const asBob = await sessionAs(baseURL!, bob.username, PASSWORD);
  await asBob.send("POST", "/api/me/friend-requests", { userId: alice.id });
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread", { timeout: 15_000 });
});
