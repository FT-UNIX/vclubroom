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

/** The checks every page passes. */
async function checkPage(page: Page, path: string) {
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
  expect(errors, `${path}: no script errors`).toEqual([]);
}

export function defineLayoutGates() {
  test.describe.configure({ mode: "serial" });                       // one admin login for all, under nginx's limit

  for (const size of SIZES) {
    for (const scheme of SCHEMES) {
      test(`public pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, false);
        const page = await ctx.newPage();
        for (const path of PUBLIC) await checkPage(page, path);
        await ctx.close();
      });

      test(`member pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, true);
        const page = await ctx.newPage();
        const club = await someClub(baseURL!);
        for (const path of [...MEMBER, ...(club ? [`/c/${club}`] : [])]) await checkPage(page, path);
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
}
