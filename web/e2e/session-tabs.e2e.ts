import { expect, type Page, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * #1083 (LU-1): two tabs of one browser share the session cookie. Logging out in one and logging in as someone else
 * must leave the other tab with nothing of the first person, and sending from it must not go out as the second.
 * #1398: a send held behind an Undo is dropped, not sent as the new person, when the other tab reloads.
 * Logs in 5 times (the admin through the API, then the two people, twice): wait a minute between runs (5 a minute).
 */

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const first = { username: `e2e-tab1-${suffix}`, name: `E2E Tabfirst ${suffix}` };
const second = { username: `e2e-tab2-${suffix}`, name: `E2E Tabsecond ${suffix}` };
let firstId = "";

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  for (const person of [first, second]) {
    const made = await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
    if (person === first) firstId = made.id;
  }
  expect(firstId, "the first person's id").toBeTruthy();
  await admin.send("POST", "/api/me/friend-requests", { userId: firstId });     // for #1398's held Decline
});

async function passwordLogin(page: Page, username: string) {
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in with password" }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** The mark left in a tab's window; null once the tab has reloaded. */
const marked = (page: Page) => page.evaluate(() => (window as unknown as { tabMark?: number }).tabMark ?? null);

test("logging out and in as someone else in one tab empties and reloads the other", async ({ page }) => {
  await page.goto("/login");
  await passwordLogin(page, first.username);
  const other = await page.context().newPage();
  await other.goto("/settings/profile");
  await expect(other.getByRole("button", { name: /^Account menu/ })).toBeVisible();
  await expect(other.locator("body")).toContainText(first.name);
  await other.evaluate(() => { (window as unknown as { tabMark: number }).tabMark = 1; });   // gone once it reloads

  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();

  // The other tab reloaded to the login page, with nothing of the first person
  await expect(other).toHaveURL(/\/login/);
  expect(await marked(other)).toBeNull();
  await expect(other.locator("body")).not.toContainText(first.name);
  await expect(other.getByRole("status").filter({ hasText: "You logged out in another tab." })).toBeVisible();   // F408-3
  await expect(page.getByText("You logged out in another tab.")).toHaveCount(0);                                  // not where I did

  await other.evaluate(() => { (window as unknown as { tabMark: number }).tabMark = 2; });
  await page.goto("/login");
  await passwordLogin(page, second.username);

  // It follows the new person: reloaded again, and whatever it sends is the second person's, shown as theirs
  await expect.poll(() => marked(other)).toBeNull();
  await other.goto("/settings/profile");
  await expect(other.locator("body")).toContainText(second.name);
  await expect(other.locator("body")).not.toContainText(first.name);
});

test("a held Undo is dropped, not sent as the new person, when another tab logs in as someone else (#1398)", async ({ page }) => {
  await page.goto("/login");
  await passwordLogin(page, first.username);
  const other = await page.context().newPage();
  const sent: string[] = [];
  other.on("request", (request) => { if (/\/api\/me\/friend-requests\/[^/]+\/decline/.test(request.url())) sent.push(request.url()); });
  await other.goto("/people/requests");
  await other.getByRole("button", { name: "Decline" }).click();
  await expect(other.getByText(/^Request from .* declined\.$/)).toBeVisible();       // held for 10 s behind Undo
  await other.evaluate(() => { (window as unknown as { tabMark: number }).tabMark = 3; });

  // Tab one logs in as the second person straight away (no logout first), as the login form would after a switch
  const xsrf = (await page.context().cookies()).find((c) => c.name === "XSRF-TOKEN")?.value ?? "";
  let login = await page.request.post("/api/auth/login", { data: { username: second.username, password: PASSWORD }, headers: { "X-XSRF-TOKEN": xsrf } });
  for (let tries = 0; login.status() === 429 && tries < 6; tries++) {
    await page.waitForTimeout(15_000);                                                    // 5 logins a minute
    login = await page.request.post("/api/auth/login", { data: { username: second.username, password: PASSWORD }, headers: { "X-XSRF-TOKEN": xsrf } });
  }
  expect(login.ok(), `log in as the second person: ${login.status()}`).toBeTruthy();
  await page.goto("/settings/profile");
  await expect(page.locator("body")).toContainText(second.name);

  // The other tab reloaded as the second person, and the first person's Decline never went out
  await expect.poll(() => marked(other)).toBeNull();
  await other.waitForLoadState("networkidle");
  expect(sent).toEqual([]);
});
