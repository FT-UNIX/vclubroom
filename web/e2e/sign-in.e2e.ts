import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Browser, type BrowserContextOptions, expect, type Page, request, test } from "@playwright/test";

/**
 * Signing in on the Next.js app (E43-S03): the redirect for a page that needs it, the password, a second factor, the
 * hand-off to 42, the shell rendered logged in by the server, and a live notification. The people are made through the
 * API first, as the bootstrap admin, with a unique suffix, so it can run again on the same database.
 *
 * nginx allows 5 logins a minute per address (frontend/nginx/default.conf): the suite logs in 5 times, reusing Alice's
 * browser session after the first test. Wait a minute between runs.
 */

const ADMIN = { username: process.env.E2E_ADMIN_USERNAME ?? "admin", password: process.env.E2E_ADMIN_PASSWORD ?? "change-me-admin" };
const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const alice = { username: `e2e-alice-${suffix}`, name: `E2E Alice ${suffix}`, id: "" };
const bob = { username: `e2e-bob-${suffix}`, name: `E2E Bob ${suffix}`, id: "" };
const carol = { username: `e2e-carol-${suffix}`, name: `E2E Carol ${suffix}`, id: "", secret: "", usedStep: 0 };

/**
 * An API session like the browser's: the XSRF cookie from /api/auth/csrf, sent back in X-XSRF-TOKEN. With a second
 * factor, its code from `secret` after the password.
 */
async function sessionAs(baseURL: string, username: string, password: string, secret?: string) {
  const api = await request.newContext({ baseURL });
  await api.get("/api/auth/csrf");
  const xsrf = async () => ({ "X-XSRF-TOKEN": (await api.storageState()).cookies.find((c) => c.name === "XSRF-TOKEN")?.value ?? "" });
  const login = await api.post("/api/auth/login", { data: { username, password }, headers: await xsrf() });
  // With an authenticator the password step answers 401 TWO_FACTOR_REQUIRED, and the session waits for the code
  const waiting = login.status() === 401 && (await login.json()).code === "TWO_FACTOR_REQUIRED";
  expect(login.ok() || (waiting && !!secret), `log in as ${username}: ${login.status()}`).toBeTruthy();
  if (waiting && secret) {
    const second = await api.post("/api/auth/two-factor", { data: { code: totp(secret) }, headers: await xsrf() });
    expect(second.ok(), `second factor for ${username}`).toBeTruthy();
  }
  const send = async (method: "POST" | "PATCH" | "PUT", path: string, data: unknown) => {
    const response = await api.fetch(path, { method, data, headers: await xsrf() });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBeTruthy();
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  return { api, send };
}

/** RFC 6238 with the authenticator defaults: SHA-1, 30 s, 6 digits. */
function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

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

/**
 * The bootstrap admin, who needs a second factor where the stack has APP_TWO_FACTOR_KEY (E23-S03): given in
 * E2E_ADMIN_TOTP_SECRET, or set up here on a fresh stack, printing the secret for the next runs.
 */
async function adminSession(baseURL: string) {
  // Kept for the next run against the same stack (Playwright empties test-results/ at the start of each run)
  const SAVED_SECRET = path.join(tmpdir(), `clubroom-e2e-admin-totp-${new URL(baseURL).host.replace(/[^a-z0-9]/gi, "-")}`);
  const known = process.env.E2E_ADMIN_TOTP_SECRET ?? (existsSync(SAVED_SECRET) ? readFileSync(SAVED_SECRET, "utf8") : undefined);
  const admin = await sessionAs(baseURL, ADMIN.username, ADMIN.password, known);
  const me = await (await admin.api.get("/api/me")).json();
  if (me.twoFactorSetupRequired) {
    const { secret } = await admin.send("POST", "/api/me/two-factor", { password: ADMIN.password });
    await admin.send("POST", "/api/me/two-factor/confirm", { code: totp(secret) });
    writeFileSync(SAVED_SECRET, secret, { mode: 0o600 });
    console.log(`The admin now has a second factor: run again with E2E_ADMIN_TOTP_SECRET=${secret}`);
  }
  return admin;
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
