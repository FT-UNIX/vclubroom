import { expect, test } from "@playwright/test";

/**
 * ON-1 (#1779, shared-patterns.md code-loading rule 1): a link followed offline. The App Router can't fetch the page,
 * and fell back to a full browser navigation: the browser's own offline page replaced the app, and anything typed in
 * it. Now the address changes, the page area says "You're offline." under the app's header and nav, and the page
 * loads by itself once the connection is back.
 */
test("a link followed offline keeps the app, says so, and loads the page once back online", async ({ page, context }) => {
  await page.goto("/rules", { waitUntil: "networkidle" });           // a public page, with the header's links
  const header = page.getByRole("link", { name: "Clubroom, home" });
  await expect(header).toBeVisible();

  await context.setOffline(true);
  await page.getByRole("navigation").getByRole("link", { name: "Clubs" }).first().click();
  await expect(page).toHaveURL(/\/clubs$/);
  // OL-3: the heading, not the text (the offline banner says "You're offline." too)
  await expect(page.getByRole("heading", { name: "You're offline." })).toBeVisible();
  await expect(header).toBeVisible();                                 // still the app, not the browser's page

  await context.setOffline(false);
  await expect(page.getByRole("heading", { name: "You're offline." })).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/clubs$/);
});
