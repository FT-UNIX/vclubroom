import { expect, type Page, test } from "@playwright/test";
import { secondStep } from "./two-factor";

/**
 * #1111 FC-1..FC-4 (#1371's gates): in forced colors (Windows high contrast) backgrounds and box-shadows go, so state
 * drawn only by a fill vanishes. theme.css draws it with system colours, underlines and outlines; here the browser's
 * computed style says whether a switch, a radio, the current tab and a highlighted menu item still show.
 */
test.use({ colorScheme: "light" });

const ADMIN = { username: process.env.E2E_ADMIN_USERNAME ?? "admin", password: process.env.E2E_ADMIN_PASSWORD ?? "change-me-admin" };

const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** Logs the browser's own context in as the admin, as the SPA does (the XSRF cookie, then the login). */
async function logIn(page: Page) {
  const api = page.request;
  await api.get("/api/auth/csrf");
  const xsrf = async () => ({ "X-XSRF-TOKEN": (await page.context().cookies()).find((c) => c.name === "XSRF-TOKEN")?.value ?? "" });
  const login = await api.post("/api/auth/login", { data: ADMIN, headers: await xsrf() });
  if (login.status() === 401 && (await login.json()).code === "TWO_FACTOR_REQUIRED") {
    const secret = process.env.E2E_ADMIN_TOTP_SECRET;
    expect(secret, "set E2E_ADMIN_TOTP_SECRET (the harness's .env has HARNESS_ADMIN_TOTP_SECRET)").toBeTruthy();
    expect(await secondStep(async (code) => api.post("/api/auth/two-factor", { data: { code }, headers: await xsrf() }), secret!)).toBeTruthy();
  } else {
    expect(login.ok(), "log in as the admin").toBeTruthy();
  }
}

test.describe("forced colors (#1111)", () => {
  test.beforeEach(async ({ page }) => { await page.emulateMedia({ forcedColors: "active" }); });

  test("a selected radio shows its dot (FC-2)", async ({ page }) => {
    await page.goto("/cant-log-in");
    const radio = page.getByRole("radio").first();
    await radio.check();
    expect(await background(page, "[data-slot='radio-indicator']")).not.toBe(await canvas(page));
  });

  test("only the focused control draws an outline, never every button (MK-2)", async ({ page }) => {
    await page.goto("/cant-log-in");
    const button = page.locator("button.outline-hidden").first();
    await expect(button).toBeVisible();
    expect(await button.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");                                           // by keyboard, so :focus-visible
    await expect(button).toBeFocused();
    expect(await button.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
  });

  test("a switch shows its thumb and on differs from off; the current tab is underlined; a highlighted menu item is outlined (FC-1, FC-3, FC-4)", async ({ page }) => {
    await logIn(page);
    await page.goto("/settings/notifications");
    const toggle = page.locator("[data-slot='switch']").first();
    await expect(toggle).toBeVisible();
    expect(await toggle.locator("[data-slot='switch-thumb']").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await canvas(page));
    const track = () => toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
    const before = await track();
    await toggle.click();
    await expect.poll(track).not.toBe(before);
    await toggle.click();                                                       // as it was

    const current = page.locator("[aria-current='page']").first();
    expect(await current.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");

    await page.locator("button[data-account-menu]").click();
    await page.keyboard.press("ArrowDown");
    const item = page.locator("[role='menuitem']:focus");
    await expect(item).toHaveCount(1);
    expect(await item.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
  });
});
