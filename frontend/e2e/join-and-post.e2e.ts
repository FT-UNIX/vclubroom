import { expect, test } from "@playwright/test";
import { ADMIN, makePerson, PASSWORD, sessionAs, waitForSpaces } from "./session";

/**
 * The key flow (E16-S07): a student logs in with a local account, joins an OPEN club, posts in its forum and finds
 * the post on the club's home page. The data is made through the API first, as the bootstrap admin, with a unique
 * suffix, so the test can run again and again on the same database.
 */

const suffix = Date.now().toString(36);
const student = { username: `e2e-student-${suffix}`, name: `E2E Student ${suffix}` };
let clubSlug = "";

test.beforeAll(async ({ baseURL }) => {
  const admin = await sessionAs(baseURL!, ADMIN.username, ADMIN.password);
  const owner = { username: `e2e-owner-${suffix}`, name: `E2E Owner ${suffix}` };
  const founder = await makePerson(admin, baseURL!, owner);           // one login each: the proxy allows 5 a minute
  await makePerson(admin, baseURL!, student);
  const club = await founder.send("POST", "/api/clubs", { name: `E2E Club ${suffix}`, category: "Tech" });
  clubSlug = club.slug;
  await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {});
  await waitForSpaces(founder.api, club.id);
  await founder.send("PATCH", `/api/clubs/${club.id}`, { joinPolicy: "OPEN" });
});

test("a student joins an open club, posts, and sees the post on the club page", async ({ page }) => {
  const text = `Hello from the e2e test ${suffix}`;

  // a real log-in through the page; the proxy lets an address log in 5 times a minute, so a refused try waits for the
  // next slot and goes again (#1778's CI run: the suite's earlier logins had used the burst)
  for (let tries = 0; ; tries++) {
    await page.goto("/login");
    await page.locator("#username").fill(student.username);
    await page.locator("#password").fill(PASSWORD);
    await page.getByRole("button", { name: "Log in with password" }).click();
    try {
      await expect(page).toHaveURL(/\/$/, { timeout: 5_000 });
      break;
    } catch (error) {
      if (tries >= 5) throw error;
      await page.waitForTimeout(13_000);
    }
  }

  await page.goto(`/c/${clubSlug}`);
  await page.getByRole("button", { name: "Join club" }).click();
  await expect(page.getByRole("button", { name: /Member/ })).toBeVisible();

  await page.getByRole("navigation", { name: "Spaces" }).getByRole("link", { name: "Posts" }).click();
  await page.getByRole("textbox", { name: "Write a post" }).fill(text);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText(text)).toBeVisible();

  await page.goto(`/c/${clubSlug}`);
  await expect(page.getByRole("region", { name: "Latest posts" }).getByText(text)).toBeVisible();
});
