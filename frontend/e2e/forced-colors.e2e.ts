import { expect, type Page, test } from "@playwright/test";
import { ADMIN, makePerson, type Session, sessionAs } from "./session";

/**
 * #1111 FC-1..FC-4 (#1371's gates): in forced colors (Windows high contrast) backgrounds and box-shadows go, so state
 * drawn only by a fill vanishes. theme.css draws it with system colours, underlines and outlines; here the browser's
 * computed style says whether a switch, a radio, the current tab and a highlighted menu item still show.
 */
test.use({ colorScheme: "light" });

const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/**
 * #844 (c): an ordinary member signs the browser in (these checks need no admin rights): one per worker, made by the
 * admin through the API, its cookies given to each test's browser, so a run logs in once. The harness's admin is left
 * in its own setup (#1841), where every page is a setup screen: as the admin, the switch check found no switch.
 */
let member: Promise<Session> | null = null;
async function logIn(page: Page) {
  const base = test.info().project.use.baseURL ?? process.env.E2E_BASE_URL ?? "http://localhost:8080";
  member ??= (async () => makePerson(await sessionAs(base, ADMIN.username, ADMIN.password), base,
    { username: `e2e-colours-${Date.now().toString(36)}`, name: "Rita Colours" }))();
  await page.context().addCookies(await (await member).cookies());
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
    const track = () => toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
    // the thumb shows against what it sits on, its track (a checked one's thumb is HighlightText on Highlight), and an
    // unfilled track against the page (#844's run: compared with the page alone, a checked switch read as no thumb)
    const thumb = () => toggle.locator("[data-slot='switch-thumb']").evaluate((el) => getComputedStyle(el).backgroundColor);
    const ground = async () => { const t = await track(); return t === "rgba(0, 0, 0, 0)" || t === "transparent" ? canvas(page) : t; };
    expect(await thumb()).not.toBe(await ground());
    const before = await track();
    await toggle.click();
    await expect.poll(track).not.toBe(before);
    await toggle.click();                                                       // as it was

    const current = page.locator("[aria-current='page']").first();
    expect(await current.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");

    await page.locator("button[data-account-menu]").click();
    await expect(page.getByRole("menu")).toBeVisible();                         // #844's run: ArrowDown came before it
    await page.keyboard.press("ArrowDown");
    // the account menu opens with its status choices (menuitemradio), so the first item ArrowDown reaches is one of
    // those: any menu item role counts (#844's runs looked for role=menuitem only and found none)
    const item = page.locator("[role^='menuitem']:focus");
    await expect(item).toHaveCount(1);
    expect(await item.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
  });
});
