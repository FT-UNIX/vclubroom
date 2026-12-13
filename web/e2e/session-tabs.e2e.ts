import { expect, type Page, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * #1083 (LU-1): two tabs of one browser share the session cookie. Logging out in one and logging in as someone else
 * must leave the other tab with nothing of the first person, and sending from it must not go out as the second.
 * Logs in 3 times (the admin through the API, then two people in the form): wait a minute between runs (5 a minute).
 */

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const first = { username: `e2e-tab1-${suffix}`, name: `E2E Tabfirst ${suffix}` };
const second = { username: `e2e-tab2-${suffix}`, name: `E2E Tabsecond ${suffix}` };

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  for (const person of [first, second]) {
    await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
  }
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
