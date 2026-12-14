import { expect, type Page, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * U-293 A (#1436): when a session ends, nothing of that person's stays readable on the page or in the cache until
 * someone logs in, the next person in the tab sees none of it, and the person's own draft comes back when they log in
 * again. Logs in 5 times (the admin through the API, then A, B, A): wait a minute between runs (5 a minute).
 */

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const ada = { username: `e2e-end-a-${suffix}`, name: `E2E Endada ${suffix}` };
const rui = { username: `e2e-end-b-${suffix}`, name: `E2E Endrui ${suffix}` };
const SECRET = `private words ${suffix}`;
const DRAFT = `half a thought ${suffix}`;
let conversationId = "";

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  let adaId = "";
  for (const person of [ada, rui]) {
    const made = await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
    if (person === ada) adaId = made.id;
  }
  // a direct conversation of Ada's, with words nobody else may read
  conversationId = (await admin.send("POST", "/api/conversations", { userIds: [adaId] })).id;
  await admin.send("POST", `/api/conversations/${conversationId}/messages`, { body: SECRET });
});

async function passwordLogin(page: Page, username: string) {
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in with password" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** What the page's query cache holds (the hook exists only in a browser marked for these tests). */
const cached = (page: Page) => page.evaluate(() => (window as unknown as { __clubroomCache?: () => string }).__clubroomCache?.() ?? null);

test("an ended session leaves nothing readable, the next person sees none of it, and the draft comes back (U-293 A)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("clubroom:e2e-hooks", "1"));

  // 1. Ada logs in, opens the conversation and starts writing
  await page.goto("/login");
  await passwordLogin(page, ada.username);
  await page.goto(`/messages/${conversationId}`);
  await expect(page.getByText(SECRET)).toBeVisible();
  await page.getByRole("textbox", { name: "Write a message" }).fill(DRAFT);
  const before = await cached(page);
  if (before === null) test.info().annotations.push({ type: "skipped", description: "no cache hook in this build: the cache isn't checked" });
  else expect(before, "the cache had her conversation").toContain(SECRET);

  // 2. Her session ends (the cookie goes, as when it expires or is revoked), and the page acts
  await page.context().clearCookies({ name: "SESSION" });
  await page.getByRole("link", { name: /^People/ }).first().click();
  await expect(page.getByText("Your session ended. Log in again to carry on.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(SECRET);
  if (before !== null) expect(await cached(page), "nothing of hers is left in the cache").not.toContain(SECRET);

  // 3. Rui logs in in the same tab: none of Ada's conversations, nor her draft
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/login\?ended=1/);
  await passwordLogin(page, rui.username);
  await page.goto("/messages");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(SECRET);
  await expect(page.locator("body")).not.toContainText(DRAFT);
  if (before !== null) expect(await cached(page)).not.toContain(SECRET);

  // 4. Ada logs back in: her draft is in that conversation's composer again
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await passwordLogin(page, ada.username);
  await page.goto(`/messages/${conversationId}`);
  await expect(page.getByRole("textbox", { name: "Write a message" })).toHaveValue(DRAFT);
});
