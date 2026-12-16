import { type Browser, type BrowserContext, type BrowserContextOptions, expect, type Page, test } from "@playwright/test";
import { adminSession, memberSession, sessionAs } from "./session";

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
/** The admin console's pages (G-8, AL-1), as the admin. */
const ADMIN_PAGES = ["/admin/health", "/admin/audit"];

/** A public club to open (/c/{slug}), if the stack has one. */
async function someClub(baseURL: string): Promise<string | null> {
  const admin = await adminSession(baseURL);
  const answer = await admin.api.get("/api/public/clubs");
  if (!answer.ok()) return null;
  const body = await answer.json() as { items?: { slug?: string }[] } | { slug?: string }[];
  const list = Array.isArray(body) ? body : body.items ?? [];
  return list.find((club) => club.slug)?.slug ?? null;
}

async function context(browser: Browser, baseURL: string, options: BrowserContextOptions, member: boolean, as: "member" | "admin" = "member") {
  // #844 (c): signed in as an ordinary member; the admin only where admin rights are the point
  const session = !member ? null : as === "admin" ? await adminSession(baseURL) : await memberSession(baseURL);
  const storageState = session ? await session.api.storageState() : undefined;
  return unclipped(await browser.newContext({ ...options, baseURL, storageState }));
}

/**
 * #1841: the harness's admin is left in its own setup (two-factor was on before its account step), so every page it
 * opens is a setup screen. Its checks say so and skip until the server finishes that setup; then they run as written.
 */
async function adminStillSettingUp(baseURL: string): Promise<boolean> {
  const me = await (await (await adminSession(baseURL)).api.get("/api/me")).json() as { adminSetup?: string | null };
  return !!me.adminSetup;
}

/**
 * PT-25: production clips html sideways as a safety net; the gates run without it (data-no-clip), so a page that would
 * scroll sideways still fails here rather than being hidden.
 */
async function unclipped(ctx: BrowserContext): Promise<BrowserContext> {
  await ctx.addInitScript(() => {
    const mark = () => document.documentElement.setAttribute("data-no-clip", "");
    if (document.documentElement) mark(); else document.addEventListener("DOMContentLoaded", mark);
  });
  return ctx;
}

/**
 * LY-9's known cuts, allowed for now and said so here: the compact club header while scrolling (CL-3), and Admin ›
 * People's rows (AP-2, v1.6.0).
 */
const ALLOWED_CUTS = ["header [data-club-title]"];
/**
 * Two-line clamps by design: the bell's notice bodies (NT-1:23; NM-8's security notice shows two lines there, and the
 * Notifications page shows every body in full), and a name marked data-clamp-tooltip: Home's club tiles (#1855, design
 * call b), whose whole name is in the link's name and in a tooltip. Nothing else.
 */
const ALLOWED_CLAMPS = [...ALLOWED_CUTS, "[data-bell] [role=menuitem] *", "[data-clamp-tooltip]"];
const CUT_PAGES_ALLOWED = ["/admin/people"];

/**
 * LY-5: on the phone, a button or link the size of a fingertip (44 px), apart from links inside running text. The 44 px
 * may come from an invisible ::before/::after (HIT_AREA_44) or from the row or label around a switch or checkbox, which
 * is the target; hidden ones (sr-only, clipped, a transparent file input under its label) aren't targets at all.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const short = (r: { width: number; height: number }) => Math.min(r.width, r.height);
    const hidden = (el: HTMLElement, style: CSSStyleDeclaration) => style.visibility === "hidden" || style.opacity === "0"
      || /rect\(0/.test(style.clip) || /inset\(50%|inset\(100%/.test(style.clipPath) || el.closest("[aria-hidden=true], .sr-only") !== null;
    const pseudo = (el: Element, which: "::before" | "::after") => {
      const p = getComputedStyle(el, which);
      if (p.content === "none" || p.position !== "absolute") return 0;
      const box = el.getBoundingClientRect();
      const px = (v: string) => (v.endsWith("px") ? Number.parseFloat(v) : 0);
      // a negative inset grows the pseudo element past its box
      return Math.min(box.width - px(p.left) - px(p.right), box.height - px(p.top) - px(p.bottom));
    };
    return [...document.querySelectorAll<HTMLElement>("button, a[href], [role=button], [role=tab], [role=switch], select, input:not([type=hidden])")]
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.display === "inline" || el.closest("p") || hidden(el, style) || el.closest("[data-hit44]")) return false;   // data-hit44: HIT_AREA_44 says so
        const box = el.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) return false;
        const size = Math.max(short(box), pseudo(el, "::before"), pseudo(el, "::after"));
        if (size >= 43.5) return false;
        // a switch, checkbox or radio: its label or row is the target
        const toggle = el.getAttribute("role") === "switch" || el.getAttribute("role") === "checkbox" || el.getAttribute("role") === "radio"
          || (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio"));
        const holder = toggle ? el.closest("label, li, [data-slot=field], tr") : null;
        return !(holder && short(holder.getBoundingClientRect()) >= 43.5);
      })
      .map((el) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`);
  });
}

/**
 * #1814 (LY-5's any-pointer audit): every pair of tap targets whose touch boxes overlap though the targets themselves
 * don't, so a press meant for one lands on the other. A touch box is the element's box grown to its absolute ::before
 * or ::after (HIT_AREA_44, a checkbox's inset), centred as both are. Report-only for now: the audit's list.
 */
async function overlappingTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const label = (el: Element) => `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 30)}"`;
    const px = (v: string) => (v.endsWith("px") ? Number.parseFloat(v) : 0);
    const targets = [...document.querySelectorAll<HTMLElement>("button, a[href], [role=button], [role=tab], [role=switch], [role=checkbox], [role=radio], select, input:not([type=hidden])")]
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.visibility === "hidden" || el.closest("[aria-hidden=true], .sr-only, [hidden]")) return false;
        const box = el.getBoundingClientRect();
        return box.width > 1 && box.height > 1;
      })
      .map((el) => {
        const box = el.getBoundingClientRect();
        let w = box.width, h = box.height;
        for (const which of ["::before", "::after"] as const) {
          const p = getComputedStyle(el, which);
          if (p.content === "none" || p.position !== "absolute") continue;
          w = Math.max(w, px(p.width)); h = Math.max(h, px(p.height));
        }
        const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
        return { el, box, touch: { l: cx - w / 2, r: cx + w / 2, t: cy - h / 2, b: cy + h / 2 } };
      });
    const overlap = (a: { l: number; r: number; t: number; b: number }, b: { l: number; r: number; t: number; b: number }) =>
      Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
    const rect = (r: DOMRect) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom });
    const found: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const a = targets[i]!, b = targets[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el) || overlap(rect(a.box), rect(b.box))) continue;
        if (overlap(a.touch, b.touch)) found.push(`${label(a.el)} × ${label(b.el)}`);
      }
    }
    return [...new Set(found)];
  });
}

/** #1814: the audit's findings go to the report (an annotation and the log) without failing the run. */
async function reportOverlaps(page: Page, path: string, where: string) {
  const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  const pairs = await overlappingTargets(page);
  if (pairs.length === 0) return;
  const line = `${where}${coarse ? "" : " (pointer not coarse)"} ${path}: ${pairs.join("; ")}`;
  test.info().annotations.push({ type: "hit-area overlap (LY-5, #1814)", description: line });
  console.log(`HIT-AREA OVERLAP ${line}`);
}

/** LY-9: a product word cut short: an ellipsis on one line, or a line clamp, on a name, title or label that doesn't fit. */
async function cutWords(page: Page): Promise<string[]> {
  return page.evaluate(([cuts, clamps]) => [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((el) => {
      const style = getComputedStyle(el) as CSSStyleDeclaration & { webkitLineClamp?: string };
      // nothing anyone sees: a visually hidden control or text (sr-only clips it to 1 px), or one hidden outright (#1848:
      // a file picker's sr-only input read as cut)
      if (el.closest(".sr-only, [hidden], [aria-hidden=true]") || /rect\(0/.test(style.clip) || style.visibility === "hidden") return false;
      if (style.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) return !cuts.some((s) => el.matches(s));
      const clamp = style.webkitLineClamp ?? style.getPropertyValue("-webkit-line-clamp");
      if (clamp && clamp !== "none" && el.scrollHeight > el.clientHeight + 1) return !clamps.some((s) => el.matches(s));
      return false;
    })
    // an element cut with no text of its own says what it is, to find it (#844's run reported "")
    .map((el) => (el.textContent ?? "").trim().slice(0, 40) || `<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 60)}">`),
    [ALLOWED_CUTS, ALLOWED_CLAMPS] as const);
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

/** Console errors an app's run expects (defineLayoutGates' allowedConsole); none for the Next app. */
let allowedConsole: RegExp[] = [];

/** The checks every page passes. #1818: soft, so one run reports every check on every page, failing at the end. */
async function checkPage(page: Page, path: string, phone = false) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !allowedConsole.some((pattern) => pattern.test(message.text()))) errors.push(message.text());
  });
  // #1848: a console "Failed to load resource" doesn't say which; the refused request's status and path do (no query:
  // it can carry tokens)
  page.on("response", (response) => {
    // 401 is a signed-out session check (allowed as a console line above); everything else at 400 or more is said
    if (response.status() >= 400 && response.status() !== 401) {
      const url = new URL(response.url());
      errors.push(`${response.status()} ${response.request().method()} ${url.pathname}`);
    }
  });
  const response = await page.goto(path, { waitUntil: "networkidle" });
  expect.soft(response?.status() ?? 200, `${path} answers`).toBeLessThan(400);
  await checkHere(page, path, phone, errors);
}

/** The same checks on the page as it is now (after picking something on it, say). */
async function checkHere(page: Page, path: string, phone = false, errors: string[] = []) {
  // #844: a missing h1 says where the page was, with a screenshot (uploaded by CI when the run fails)
  const shown = await page.locator("h1").first().waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  expect.soft(shown, `${path} has its h1 (the page was at ${page.url()})`).toBe(true);
  if (!shown) await page.screenshot({ path: test.info().outputPath(`no-h1${path.replace(/[^a-z0-9]+/gi, "-")}.png`) }).catch(() => undefined);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect.soft(overflow, `${path} is no wider than the window`).toBeLessThanOrEqual(1);
  const endless = await page.evaluate(() => document.getAnimations()
    .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity)
    .map((a) => (a.effect as KeyframeEffect | null)?.target?.nodeName ?? "?"));
  expect.soft(endless, `${path}: nothing animates forever with reduced motion`).toEqual([]);
  if (phone) expect.soft(await smallTargets(page), `${path}: every button and link is 44 px on the phone (LY-5)`).toEqual([]);
  if (phone) await reportOverlaps(page, path, "phone");
  if (!CUT_PAGES_ALLOWED.includes(path)) expect.soft(await cutWords(page), `${path}: no name, title or label cut short`).toEqual([]);
  expect.soft(await coveredFocus(page), `${path}: no fixed bar covers what has focus`).toEqual([]);
  expect.soft(errors, `${path}: no script errors`).toEqual([]);
}

/**
 * `allowedConsole`: console errors an app's run expects and the gates let pass, as the SPA's signed-out session check
 * (GET /api/me answers 401, which Chromium logs). The Next app's run passes none, so it stays strict.
 */
export function defineLayoutGates({ allowedConsole: allowed = [] }: { allowedConsole?: RegExp[] } = {}) {
  allowedConsole = allowed;

  // #1818: the public pages need no login, so they run on their own: one that fails never skips the others
  test.describe("signed out", () => {
    for (const size of SIZES) {
      for (const scheme of SCHEMES) {
        test(`public pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
          const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, false);
          const page = await ctx.newPage();
          for (const path of PUBLIC) await checkPage(page, path, size.name === "360 px");
          await ctx.close();
        });
      }
    }
  });

  // #1818: not serial either, so one failing gate never skips the next; one worker runs them in order and keeps one
  // admin login (adminSession), and a restarted worker's new login waits its turn under nginx's limit (session.ts)
  test.describe("signed in", () => {

  for (const size of SIZES) {
    for (const scheme of SCHEMES) {
      test(`member pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, true);
        const page = await ctx.newPage();
        const club = await someClub(baseURL!);
        for (const path of [...MEMBER, ...(club ? [`/c/${club}`] : [])]) await checkPage(page, path, size.name === "360 px");
        await ctx.close();
      });

      // G-8, AL-1: the admin console's pages, as the admin; they wait for #1841
      test(`admin pages at ${size.name}, ${scheme}, reduced motion`, async ({ browser, baseURL }) => {
        test.skip(await adminStillSettingUp(baseURL!), "the harness admin is still in its own setup (#1841)");
        const ctx = await context(browser, baseURL!, { ...size.options, colorScheme: scheme, reducedMotion: "reduce" }, true, "admin");
        const page = await ctx.newPage();
        for (const path of ADMIN_PAGES) await checkPage(page, path, size.name === "360 px");
        await ctx.close();
      });
    }
  }

  // #1814: a touch laptop (a wide window, a mouse and a touch screen) with the touch boxes on, as any-pointer would
  // turn them on; report-only, the audit's list before HIT_AREA_44 moves there
  test("touch boxes never overlap a neighbour on a touch laptop at 1280 (report-only, #1814)", async ({ browser, baseURL }) => {
    const ctx = await context(browser, baseURL!, { viewport: { width: 1280, height: 800 }, hasTouch: true, reducedMotion: "reduce" }, true);
    const page = await ctx.newPage();
    const club = await someClub(baseURL!);
    for (const path of [...MEMBER, ...(club ? [`/c/${club}`] : [])]) {
      await page.goto(path, { waitUntil: "networkidle" });
      await reportOverlaps(page, path, "touch laptop");
    }
    await ctx.close();
  });

  test("layout shift stays under 0.1 at 360 px on slow 3G: Home, Messages, a club", async ({ browser, baseURL, browserName }) => {
    test.skip(browserName !== "chromium", "network throttling is Chromium's");
    const ctx = await context(browser, baseURL!, SIZES[0]!.options, true);
    await ctx.addInitScript(() => {
      const w = window as unknown as { __cls: number; __shifts: string[] };
      w.__cls = 0;
      w.__shifts = [];
      type Shift = PerformanceEntry & { value: number; hadRecentInput: boolean; sources?: { node?: Node | null }[] };
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Shift[]) {
          if (entry.hadRecentInput) continue;
          w.__cls += entry.value;
          // #1848: what moved, to find it when the total is over (an element's tag, id and first classes)
          const moved = (entry.sources ?? []).map(({ node }) => {
            const el = node instanceof Element ? node : node?.parentElement;
            return el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className).split(" ").slice(0, 3).join(".")}` : "?";
          });
          w.__shifts.push(`${entry.value.toFixed(3)} ${moved.join(" + ")}`);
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
      const { cls, shifts } = await page.evaluate(() => {
        const w = window as unknown as { __cls: number; __shifts: string[] };
        const seen = { cls: w.__cls, shifts: w.__shifts };
        w.__cls = 0; w.__shifts = [];                                   // each page its own (#1848)
        return seen;
      });
      if (cls >= 0.1) console.log(`LAYOUT SHIFT ${path} ${cls.toFixed(3)}: ${shifts.join("; ")}`);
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
    else skipped("iPhone landscape: no Posts | Chat control on /community; the page's own chat was used");
    const composer = page.getByRole("textbox").last();
    if (!(await composer.count())) skipped("iPhone landscape: no chat to open on this stack");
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
      else skipped("keyboard: no New event button in the first public club");
    } else skipped("keyboard: no public club, so no event dialog");
    await page.goto("/community", { waitUntil: "networkidle" });
    const report = page.getByRole("button", { name: /^Report/ }).first();
    if (await report.count()) { await report.click(); await inView("the report dialog", "Send report"); }
    else skipped("keyboard: nothing to report on /community");
    await page.goto("/admin/people", { waitUntil: "networkidle" });
    const revoke = page.getByRole("button", { name: "Revoke tokens" }).first();
    if (await revoke.count()) { await revoke.click(); await inView("a confirm with a reason", "Revoke tokens"); }
    else skipped("keyboard: no Revoke tokens on Admin › People");
    await ctx.close();
  });

  test("LY-9's flagged pages at 360 px: long names wrap, never cut", async ({ browser, baseURL }) => {
    const fx = await longNames(baseURL!);

    // AP-1: both accounts in full, and the picker's rows too; the admin's, so it waits for #1841
    if (await adminStillSettingUp(baseURL!)) skipped("AP-1: the harness admin is still in its own setup (#1841)");
    else {
      const admin = await context(browser, baseURL!, { ...SIZES[0]!.options, reducedMotion: "reduce" }, true, "admin");
      const merge = await admin.newPage();
      await checkPage(merge, `/admin/people/${fx.keepId}/merge`, true);
      await merge.getByRole("textbox", { name: "Find the account to merge in" }).fill(fx.twinLogin);
      const pick = merge.getByRole("list", { name: "Accounts" }).getByRole("button").first();
      await expect(pick, "the picker finds the other account").toBeVisible();
      expect(await cutWords(merge), "Merge accounts: the picker's rows aren't cut").toEqual([]);
      await pick.click();
      await expect(merge.getByText(fx.twinName).first()).toBeVisible();
      await checkHere(merge, "Merge accounts, both sides", true);
      await admin.close();
    }

    // the rest as the founder, in their own club (#844 c)
    const ctx = await unclipped(await browser.newContext({ ...SIZES[0]!.options, baseURL, reducedMotion: "reduce", storageState: await fx.founder.storageState() }));
    const page = await ctx.newPage();

    // CD-1, CL-3: the long name wraps on its card and in the big header
    await checkPage(page, "/clubs", true);
    await checkPage(page, `/c/${fx.slug}`, true);

    // PH-1: three long-named files waiting in the club's chat; each row's name and size stay readable
    await page.goto(fx.chatPath, { waitUntil: "networkidle" });
    const files = page.locator("input[type=file]").first();
    if (await files.count()) {
      await files.setInputFiles(["first", "second", "third"].map((name) => ({
        name: `${name}-photo-from-the-robotics-workshop-at-campus-lisboa.png`, mimeType: "image/png", buffer: PNG,
      })));
      // the chat's tiles (ChatAttachments), each with its Remove; PH-1's named rows are MediaPicker's (#844's run)
      await expect(page.locator('[data-file-action="remove"]')).toHaveCount(3);
      if (await page.locator("[data-file-row]").count()) {
        expect(await squeezedFileRows(page), "PH-1: each file row's name and size stay readable at 360 px").toEqual([]);
      } else skipped("PH-1: the chat shows tiles, not named rows");
      await checkHere(page, "the club's chat with three files", true);
    } else skipped("PH-1: the club's chat has no file input on this stack");

    // NM-8: the bell's rows clamp at two lines (allowed only there); nothing else in the menu is cut
    await page.goto("/", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^Notifications/ }).first().click();
    await expect(page.locator("[data-bell]")).toBeVisible();
    expect(await cutWords(page), "the bell: nothing cut but its two-line bodies").toEqual([]);
    await ctx.close();
  });

  for (const size of [SIZES[0]!, SIZES[2]!]) {
    test(`club settings at ${size.name}: profile, invite links, roles, members, blocked`, async ({ browser, baseURL }) => {
      const fx = await longNames(baseURL!);
      const ctx = await unclipped(await browser.newContext({ ...size.options, baseURL, reducedMotion: "reduce", storageState: await fx.founder.storageState() }));
      const page = await ctx.newPage();
      for (const sub of ["", "/profile", "/invites", "/roles", "/blocked"]) await checkPage(page, `/c/${fx.slug}/settings${sub}`, size === SIZES[0]);
      await checkPage(page, `/c/${fx.slug}/members`, size === SIZES[0]);
      await ctx.close();
    });
  }

  /**
   * LY-9's forced-colors pass (Windows high contrast, FC-1 to FC-4), once at 1280 on Home, a club, Settings › Profile and
   * a dialog: focus shows as an outline (box shadows are dropped), switches differ by more than their fill, and the
   * selected tab, chip or segment has a border or underline.
   */
  test("forced colors at 1280: focus, switches and selected items show without colour (FC-1 to FC-4)", async ({ browser, baseURL }) => {
    const fx = await longNames(baseURL!);
    const ctx = await unclipped(await browser.newContext({ ...SIZES[1]!.options, baseURL, storageState: await fx.founder.storageState() }));
    const page = await ctx.newPage();
    await page.emulateMedia({ forcedColors: "active" });
    for (const path of ["/", `/c/${fx.slug}`, "/settings/profile", "/settings/notifications"]) {
      await page.goto(path, { waitUntil: "networkidle" });
      expect(await focusWithoutOutline(page), `${path}: every focused control shows an outline`).toEqual([]);
      expect(await selectedByFillOnly(page), `${path}: selected tabs, chips and segments have a border or underline`).toEqual([]);
      const switches = await switchStates(page);
      if (switches === null) skipped(`forced colors: ${path} has no switch in both states`);
      else expect(switches, `${path}: a switch's on and off differ by more than their fill`).toBe(true);
    }
    // a dialog: the founder's New event dialog in their club
    await page.goto(`/c/${fx.slug}/events`, { waitUntil: "networkidle" });
    const opener = page.getByRole("button", { name: "New event" });
    if (await opener.count()) {
      await opener.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      expect(await focusWithoutOutline(page, 8), "a dialog: every focused control shows an outline").toEqual([]);
      await page.keyboard.press("Escape");
    } else skipped("forced colors: no New event button in the fixture club");
    await ctx.close();
  });
  });
}

/** A gate that couldn't run here says so in the report, never passing in silence. */
function skipped(what: string) {
  test.info().annotations.push({ type: "skipped", description: what });
}

type LongNames = { keepId: string; twinLogin: string; twinName: string; slug: string; chatPath: string; founder: Awaited<ReturnType<typeof sessionAs>>["api"] };
const fixtures = new Map<string, Promise<LongNames>>();

/**
 * LY-9's fixtures, made once per run: two accounts with long names (AP-1's Merge accounts) and a 45-character club
 * they found, with its chat (CD-1, CL-3, PH-1). The founder's session opens the club's settings.
 */
function longNames(baseURL: string): Promise<LongNames> {
  const made = fixtures.get(baseURL) ?? (async () => {
    const admin = await adminSession(baseURL);
    const stamp = Date.now().toString(36);
    const PASSWORD = "Layout-gates-1-5-0!";
    // #1818: an admin-made account answers 403 PASSWORD_CHANGE_REQUIRED until its temporary password is changed, so the
    // founder changes it first, and that session (kept: only other devices are logged out) makes the club
    const TEMPORARY = "Layout-gates-temporary-1!";
    const keep = { username: `ly9keep${stamp}`, displayName: "Maria Constança Albuquerque de Vasconcelos Sampaio" };
    const twin = { username: `ly9twin${stamp}`, displayName: "Maria Constança Albuquerque de Vasconcelos (old account)" };
    const keepId: string = (await admin.send("POST", "/api/admin/users", { ...keep, temporaryPassword: TEMPORARY })).id;
    await admin.send("POST", "/api/admin/users", { ...twin, temporaryPassword: TEMPORARY });   // never logs in: Merge's other side
    const founder = await sessionAs(baseURL, keep.username, TEMPORARY);
    await founder.send("PUT", "/api/me/password", { currentPassword: TEMPORARY, newPassword: PASSWORD });
    const requested = await founder.send("POST", "/api/clubs", { name: "Associação de Robótica e Eletrónica de Lisboa", category: "Tech" });
    const slug: string = (await admin.send("POST", `/api/admin/clubs/${requested.id}/approve`, {})).slug;
    await expect.poll(async () => ((await (await founder.api.get(`/api/clubs/${requested.id}/spaces`)).json()) as unknown[]).length,
      { message: "the club's default space", timeout: 15_000 }).toBeGreaterThan(0);
    type Channel = { type: string; slug: string };
    const [space] = await (await founder.api.get(`/api/clubs/${requested.id}/spaces`)).json();
    const chat = space.channels.find((channel: Channel) => channel.type === "CHAT") ?? space.channels[0];
    return { keepId, twinLogin: twin.username, twinName: twin.displayName, slug, chatPath: `/c/${slug}/s/${space.slug}/${chat.slug}`, founder: founder.api };
  })();
  fixtures.set(baseURL, made);
  return made;
}

/** PH-1: a waiting file's row keeps a text column of 140 px or more, or its name on one line, with its size in view. */
async function squeezedFileRows(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-file-row]")].flatMap((row) => {
    const text = row.querySelector<HTMLElement>("[data-file-text]");
    const name = row.querySelector<HTMLElement>("[data-file-name]");
    const size = row.querySelector<HTMLElement>("[data-file-size]");
    if (!text || !name || !size) return [`a file row without its name or size`];
    const lineHeight = Number.parseFloat(getComputedStyle(name).lineHeight) || 20;
    const oneLine = name.getBoundingClientRect().height <= lineHeight * 1.5;
    const wide = text.getBoundingClientRect().width >= 140;
    const sizeBox = size.getBoundingClientRect();
    const sizeShown = sizeBox.width > 0 && sizeBox.right <= text.getBoundingClientRect().right + 1;
    return (wide || oneLine) && sizeShown ? [] : [`"${(name.textContent ?? "").slice(0, 30)}": ${wide ? "" : "squeezed, "}${sizeShown ? "" : "size cut"}`];
  }));
}

/** FC-1: Tab through; a focused control's outline must show (forced colors drops box shadows and rings made of them). */
async function focusWithoutOutline(page: Page, presses = 25): Promise<string[]> {
  const missing: string[] = [];
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press("Tab");
    const bad = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const shows = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
      return shows ? null : `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}"`;
    });
    if (bad && !missing.includes(bad)) missing.push(bad);
  }
  return missing;
}

/** FC-3/FC-4: a selected tab, chip or segment needs a border, outline or underline: a fill alone vanishes. */
async function selectedByFillOnly(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>(
    "[role=tab][aria-selected=true], [aria-pressed=true], [role=radiogroup] [role=radio][aria-checked=true], [aria-current=page]")]
    .filter((el) => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return false;
      const marked = (style: CSSStyleDeclaration) => ["Top", "Right", "Bottom", "Left"].some((side) =>
        style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== "none" && Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0)
        || /underline/.test(style.textDecorationLine) || (style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0);
      const pseudo = (which: string) => { const p = getComputedStyle(el, which); return p.content !== "none" && marked(p); };
      return !(marked(getComputedStyle(el)) || pseudo("::before") || pseudo("::after"));
    })
    // its accessible name first (aria-label), so an icon-only control reads by name, not as "" (#844's run)
    .map((el) => `${el.getAttribute("role") ?? el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}"`));
}

/** FC-2: an on and an off switch differ by their thumb's place or their border, not only their fill; null without both. */
async function switchStates(page: Page): Promise<boolean | null> {
  return page.evaluate(() => {
    const look = (el: HTMLElement) => {
      const thumb = el.querySelector<HTMLElement>("[data-slot=switch-thumb]") ?? el.firstElementChild as HTMLElement | null;
      const style = getComputedStyle(el);
      return { thumb: thumb ? Math.round(thumb.getBoundingClientRect().left - el.getBoundingClientRect().left) : 0, border: `${style.borderStyle} ${style.borderWidth}` };
    };
    const on = document.querySelector<HTMLElement>("[role=switch][aria-checked=true]");
    const off = document.querySelector<HTMLElement>("[role=switch][aria-checked=false]");
    if (!on || !off) return null;
    const a = look(on), b = look(off);
    return a.thumb !== b.thumb || a.border !== b.border;
  });
}

/** A 1×1 PNG for the attachment row. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
