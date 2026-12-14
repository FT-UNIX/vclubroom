import { type Browser, type BrowserContextOptions, expect, type Page, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * #1371, the 1.5.0 release check: the main routes of an app at 360 px, 1280 px and 200% zoom, light and dark, with
 * reduced motion, checked in a real browser (the unit tests pin matchMedia to no match, so they only see the phone
 * layout without preferences). Each app's e2e folder runs this against its own stack (E2E_BASE_URL): the Next app's
 * (web/e2e) and the SPA's (frontend/e2e). Run through `job` before tagging, and copy the summary into the release notes.
 *
 * On every page, in every combination:
 * - it answers (no error page) and has its h1;
 * - nothing is wider than the window (no sideways scroll at 360 px or at 200%);
 * - no script errors in the console;
 * - with reduced motion, nothing animates forever (PT-34).
 * And: CLS under 0.1 on Home, Messages and a club at 360 px on slow 3G; a chat's composer in view in iPhone landscape.
 */

const SIZES: { name: string; options: BrowserContextOptions }[] = [
  { name: "360 px", options: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true } },
  { name: "1280 px", options: { viewport: { width: 1280, height: 800 } } },
  // a 1280 px laptop at 200% zoom: 640 CSS px across, twice as dense
  { name: "200% zoom", options: { viewport: { width: 640, height: 400 }, deviceScaleFactor: 2 } },
];
const SCHEMES = ["light", "dark"] as const;
const PUBLIC = ["/", "/login", "/clubs", "/status", "/whats-new", "/privacy", "/rules"];
const MEMBER = ["/", "/messages", "/calendar", "/notifications", "/people", "/settings/profile", "/settings/security"];

/** A public club to open (/c/{slug}), if the stack has one. */
async function someClub(baseURL: string): Promise<string | null> {
  const admin = await adminSession(baseURL);
  const answer = await admin.api.get("/api/public/clubs");
  if (!answer.ok()) return null;
  const body = await answer.json() as { items?: { slug?: string }[] } | { slug?: string }[];
  const list = Array.isArray(body) ? body : body.items ?? [];
  return list.find((club) => club.slug)?.slug ?? null;
}

async function context(browser: Browser, baseURL: string, options: BrowserContextOptions, member: boolean) {
  const storageState = member ? await (await adminSession(baseURL)).api.storageState() : undefined;
  return browser.newContext({ ...options, baseURL, storageState });
}

/**
 * LY-9's known cuts, allowed for now and said so here: the compact club header while scrolling (CL-3), and Admin ›
 * People's rows (AP-2, v1.6.0).
 */
const ALLOWED_CUTS = ["header [data-club-title]"];
const CUT_PAGES_ALLOWED = ["/admin/people"];

/** LY-5: on the phone, a button or link the size of a fingertip (44 px), apart from links inside running text. */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button, a[href], [role=button], [role=tab], select, input:not([type=hidden])")]
    .filter((el) => {
      const style = getComputedStyle(el);
      if (style.display === "inline" || style.visibility === "hidden" || el.closest("p, [aria-hidden=true]")) return false;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return false;
      return Math.min(box.width, box.height) < 43.5 && !(el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio"));
    })
    .map((el) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`));
}

/** LY-9: a product word cut short (text-overflow: ellipsis on a name, title or label that doesn't fit). */
async function cutWords(page: Page): Promise<string[]> {
  return page.evaluate((allowed) => [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((el) => getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1
      && !allowed.some((selector) => el.matches(selector)))
    .map((el) => (el.textContent ?? "").trim().slice(0, 40)), ALLOWED_CUTS);
}

/** LY-9: Tab through the page once; no fixed or sticky bar may sit over the focused element. */
async function coveredFocus(page: Page, presses = 40): Promise<string[]> {
  const covered: string[] = [];
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return null;
      const x = box.left + box.width / 2, y = box.top + box.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null;
      const top = document.elementFromPoint(x, y);
      return !top || el.contains(top) || top.contains(el) ? null : `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;
    });
    if (hit) covered.push(hit);
  }
  return covered;
}

/** The checks every page passes. */
async function checkPage(page: Page, path: string, phone = false) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const response = await page.goto(path, { waitUntil: "networkidle" });
  expect(response?.status() ?? 200, `${path} answers`).toBeLessThan(400);
  await expect(page.locator("h1").first(), `${path} has its h1`).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${path} is no wider than the window`).toBeLessThanOrEqual(1);
  const endless = await page.evaluate(() => document.getAnimations()
    .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity)
    .map((a) => (a.effect as KeyframeEffect | null)?.target?.nodeName ?? "?"));
  expect(endless, `${path}: nothing animates forever with reduced motion`).toEqual([]);
  if (phone) expect(await smallTargets(page), `${path}: every button and link is 44 px on the phone (LY-5)`).toEqual([]);
  if (!CUT_PAGES_ALLOWED.includes(path)) expect(await cutWords(page), `${path}: no name, title or label cut short`).toEqual([]);
  expect(await coveredFocus(page), `${path}: no fixed bar covers what has focus`).toEqual([]);
  expect(errors, `${path}: no script errors`).toEqual([]);
}

export function defineLayoutGates() {
  test.describe.configure({ mode: "serial" });                       // one admin login for all, under nginx's limit

  for (const size of SIZES) {
    for (const scheme of SCHEMES) {
      test(`public pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, false);
        const page = await ctx.newPage();
        for (const path of PUBLIC) await checkPage(page, path, size.name === "360 px");
        await ctx.close();
      });

      test(`member pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, true);
        const page = await ctx.newPage();
        const club = await someClub(baseURL!);
        for (const path of [...MEMBER, ...(club ? [`/c/${club}`] : [])]) await checkPage(page, path, size.name === "360 px");
        await ctx.close();
      });
    }
  }

  test("layout shift stays under 0.1 at 360 px on slow 3G: Home, Messages, a club", async ({ browser, baseURL, browserName }) => {
    test.skip(browserName !== "chromium", "network throttling is Chromium's");
    const ctx = await context(browser, baseURL!, SIZES[0]!.options, true);
    await ctx.addInitScript(() => {
      const w = window as unknown as { __cls: number };
      w.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
          if (!entry.hadRecentInput) w.__cls += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 });
    const club = await someClub(baseURL!);
    for (const path of ["/", "/messages", ...(club ? [`/c/${club}`] : [])]) {
      await page.goto(path, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(1_000);
      const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
      expect(cls, `${path}: cumulative layout shift`).toBeLessThan(0.1);
    }
    await ctx.close();
  });

  test("a chat's composer stays in view in iPhone landscape", async ({ browser, baseURL }) => {
    const ctx = await context(browser, baseURL!, { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true }, true);
    const page = await ctx.newPage();
    await page.goto("/community", { waitUntil: "networkidle" });
    const chat = page.getByRole("radio", { name: "Chat" }).or(page.getByRole("button", { name: "Chat" }));
    if (await chat.count()) await chat.first().click();
    const composer = page.getByRole("textbox").last();
    test.skip(!(await composer.count()), "no chat to open on this stack");
    await composer.focus();
    const box = await composer.boundingBox();
    expect(box, "the composer is on screen").not.toBeNull();
    expect(box!.y + box!.height, "the composer's bottom is in view").toBeLessThanOrEqual(390);
    await ctx.close();
  });

  test("one app banner at a time: offline with an update waiting shows only offline, wrapping at 360 px (LY-8, HP-1)", async ({ browser, baseURL }) => {
    const ctx = await context(browser, baseURL!, SIZES[0]!.options, true);
    const page = await ctx.newPage();
    // an update waiting: every API answer says a far newer release (UP-1 reads X-Clubroom-Version)
    await page.route("**/api/**", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "x-clubroom-version": "v99.0.0" } });
    });
    await page.goto("/", { waitUntil: "networkidle" });
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    const banners = page.locator("[data-app-banner]");
    await expect(banners).toHaveCount(1);
    await expect(banners.first()).toContainText("You're offline.");
    await expect(page.getByText("Clubroom was updated.")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "the strip wraps instead of widening the page").toBeLessThanOrEqual(1);
    await ctx.setOffline(false);
    await ctx.close();
  });

  test("with the keyboard up at 360 px, dialogs keep their buttons and failure line in view (LY-9, PH-3)", async ({ browser, baseURL }) => {
    // the visible viewport cut to 400 px stands in for the keyboard
    const ctx = await context(browser, baseURL!, { ...SIZES[0]!.options, viewport: { width: 360, height: 400 } }, true);
    const page = await ctx.newPage();
    const inView = async (what: string, submit: string) => {
      const dialog = page.getByRole("dialog");
      await expect(dialog, `${what} opens`).toBeVisible();
      const button = dialog.getByRole("button", { name: submit });
      await button.click();                                                // nothing filled in: its failure line shows
      const alert = dialog.getByRole("alert").first();
      const buttonBox = await button.boundingBox();
      expect(buttonBox && buttonBox.y + buttonBox.height <= 400, `${what}: "${submit}" is in view`).toBeTruthy();
      if (await alert.count()) {
        const alertBox = await alert.boundingBox();
        expect(alertBox && buttonBox && alertBox.y + alertBox.height <= buttonBox.y + 1, `${what}: the failure line sits above the buttons`).toBeTruthy();
      }
      await page.keyboard.press("Escape");
    };
    const club = await someClub(baseURL!);
    if (club) {
      await page.goto(`/c/${club}/events`, { waitUntil: "networkidle" });
      const newEvent = page.getByRole("button", { name: "New event" });
      if (await newEvent.count()) { await newEvent.click(); await inView("the event dialog", "Schedule event"); }
    }
    await page.goto("/community", { waitUntil: "networkidle" });
    const report = page.getByRole("button", { name: /^Report/ }).first();
    if (await report.count()) { await report.click(); await inView("the report dialog", "Send report"); }
    await page.goto("/admin/people", { waitUntil: "networkidle" });
    const revoke = page.getByRole("button", { name: "Revoke tokens" }).first();
    if (await revoke.count()) { await revoke.click(); await inView("a confirm with a reason", "Revoke tokens"); }
    await ctx.close();
  });
}
