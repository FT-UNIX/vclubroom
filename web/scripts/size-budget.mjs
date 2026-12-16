// E43-S02 (plan D5): fails the build when the JavaScript a cold first visit downloads, gzipped, as Chromium receives it
// from the production build, grows past the budget. The SPA's script (frontend/scripts/size-budget.mjs) counts its
// entry files; this one counts what the browser actually fetches, lazy chunks included, which is what a person waits for.
// It measures two cold first visits to SIZE_PATH ("/" by default): signed in (Home), which is what D5 budgets, and a
// visitor's (the landing page). Then, signed in, the member pages E43-S15 budgets: a club's home, members and events,
// Community, People, a profile and Messages (SIZE_PATH set: that page only).
//
//   npm run build && npm run size       Chromium: CHROMIUM_PATH, else Playwright's own (npx playwright install chromium)
import { spawn } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";

// D5: under the 340 KB the SPA's signed-in Home really downloads (E43-S01). Measured: signed-in Home 316.6 KB and the
// landing page 259.5 KB after E43-S03; 214.0 and 201.9 KB after E43-S03b (#718), which loads Markdown, the top bar's
// menus and the report and status dialogs on first use. The room left is for S04–S07's pages.
// A ratchet (E43-S13): the hard limits sit just above those numbers so the room doesn't leak away a page at a time.
// Raising one needs a reason in the PR (what the new code is, why it can't load on demand); D5's 330 stays the ceiling.
// #1505 + #1385 (1.5.1): member 260 → 264. Measured in CI on main e2228c26: club 260.6 and Community 260.1 with #1505,
// a club's settings › Profile 260.1 with #1385 (locally with both: 258.9, 259.3, 259.4). What can't load on demand: the
// first screen's new-posts parts and the feed's waiting store (they run before any action, on every feed), and the
// unsaved-changes checks (asked the moment someone leaves; loading the leave question on demand split a shared chunk and
// cost every page 1.4 KB). Well under D5's 330.
const BUDGET_KB = { member: 264, visitor: 240 };
// E43-S15: each member page within Home's budget. Measured here after E43-S15: club 243.9, members 232.6, events 236.2
// (its List; Month and Week load FullCalendar when picked), Community 251.3, People 226.0, a profile 223.0, Messages 224.1.
// E43-S07: Settings, Help and the admin console (as an admin) too. Measured: Profile settings 231.2 (260.7 while the eight
// sections shared one module), Help 215.1, the console 216.8.
// #744: a club's settings › Profile too, 250.0 (265.9 before its form's checks, zod, loaded on first use).
// #825: the calendar (its List view first) 230.0 and Notifications 218.9 too.
const PAGES = ["/c/size-club", "/c/size-club/members", "/c/size-club/events", "/community", "/people", "/u/dana", "/messages",
  "/settings/profile", "/support", "/c/size-club/settings/profile", "/calendar", "/notifications"];
const ADMIN_PAGES = ["/admin"];
const PATH = process.env.SIZE_PATH ?? "/";
const PORT = Number(process.env.SIZE_PORT ?? 5494);
const app = new URL("../.next/standalone/web/", import.meta.url);
const server = new URL("server.js", app);
if (!existsSync(server)) {
  console.error("✖ No standalone build in .next/standalone: run next build first.");
  process.exit(1);
}
// As the image does (web/Dockerfile): the standalone server serves these two only when they sit next to it
cpSync(new URL("../.next/static/", import.meta.url), new URL(".next/static/", app), { recursive: true });
cpSync(new URL("../public/", import.meta.url), new URL("public/", app), { recursive: true, dereference: true });

// A stand-in API: /api/me knows the session cookie the signed-in visit carries and answers 401 without it; a few
// answers (FIXTURES) let the member pages render as a member sees them (a club's frame and tabs, a profile); everything
// else is 404. The pages that need more data load it in the browser, and fail quietly.
const SESSION = "size-check";
const ADMIN_SESSION = "size-admin";
const ME = { id: "u-size", login: "dana", displayName: "Dana Costa", roles: [], platformRoles: [] };
const CLUB = { id: "c-size", slug: "size-club", name: "Size Club", status: "ACTIVE", visibility: "PUBLIC", category: "Tech" };
const FIXTURES = {
  "/api/me": ME,
  "/api/clubs/size-club": CLUB,
  "/api/clubs/c-size": CLUB,
  "/api/clubs/c-size/membership/me": { member: true, owner: false, roles: [], permissions: [] },
  "/api/clubs/c-size/member-summary": { total: 12 },
  "/api/clubs/c-size/spaces": [],
  "/api/users/by-login/dana/profile": { id: "u-size", login: "dana", displayName: "Dana Costa" },
  "/api/support/tickets": [],
};
const api = createServer((request, response) => {
  const cookie = request.headers.cookie ?? "";
  const admin = cookie.includes(`SESSION=${ADMIN_SESSION}`);
  const signedIn = admin || cookie.includes(`SESSION=${SESSION}`);
  const path = (request.url ?? "").split("?")[0];
  const fixture = path === "/api/me" && admin ? { ...ME, admin: true } : FIXTURES[path];
  const status = !signedIn && request.url?.startsWith("/api/me") ? 401 : fixture ? 200 : 404;
  response.writeHead(status, { "content-type": "application/json" });
  response.end(status === 200 ? JSON.stringify(fixture) : "{}");
});
await new Promise((ok) => api.listen(0, "127.0.0.1", ok));
const API_ORIGIN = `http://127.0.0.1:${api.address().port}`;

const node = spawn(process.execPath, [server.pathname], { env: { ...process.env, PORT: String(PORT), HOSTNAME: "127.0.0.1", API_ORIGIN }, stdio: "ignore" });
try {
  for (let i = 0; ; i++) {                   // up within 15 s
    try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* not yet */ }
    if (i === 60) throw new Error("the server didn't start");
    await new Promise((ok) => setTimeout(ok, 250));
  }
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  /**
   * The JavaScript of one visit. Next prefetches the pages its links point to (the top bar's Log in, the footer's
   * links), in idle time once the page works: with `prefetch: false` those requests (marked next-router-prefetch) are
   * refused, so the budget counts the page itself, as the SPA's counts its entry and not the routes it loads later.
   */
  async function visit(member, prefetch, path = PATH) {
    const context = await browser.newContext();
    if (member) await context.addCookies([{ name: "SESSION", value: member === "admin" ? ADMIN_SESSION : SESSION, url: `http://127.0.0.1:${PORT}` }]);
    const page = await context.newPage();
    if (!prefetch) await page.route("**/*", (route) => route.request().headers()["next-router-prefetch"] ? route.abort() : route.continue());
    const scripts = [];
    page.on("requestfinished", async (request) => {
      if (request.resourceType() !== "script") return;
      scripts.push((async () => ({ file: new URL(request.url()).pathname, kb: (await request.sizes()).responseBodySize / 1024 }))());
    });
    await page.goto(`http://127.0.0.1:${PORT}${path}`, { waitUntil: "networkidle" });
    const sizes = await Promise.all(scripts);
    await context.close();
    return sizes;
  }
  for (const [kind, member] of [["member", true], ["visitor", false]]) {
    const sizes = await visit(member, false);
    const withPrefetch = (await visit(member, true)).reduce((sum, { kb }) => sum + kb, 0);
    const label = member ? "Signed-in first visit" : "Visitor's first visit";
    console.log(`${label} to ${PATH}:`);
    for (const { file, kb } of sizes.sort((a, b) => b.kb - a.kb)) console.log(`${kb.toFixed(1).padStart(7)} KB  ${file}`);
    const total = sizes.reduce((sum, { kb }) => sum + kb, 0);
    console.log(`  (then ${(withPrefetch - total).toFixed(1)} KB prefetched for the pages its links point to, in idle time)`);
    if (total > BUDGET_KB[kind]) {
      console.error(`✖ ${label} downloads ${total.toFixed(1)} KB of JavaScript gzipped, ${(total - BUDGET_KB[kind]).toFixed(1)} KB over the ${BUDGET_KB[kind]} KB budget.`);
      console.error("  Load the new code with its route or on demand (next/dynamic), or raise BUDGET_KB in web/scripts/size-budget.mjs on purpose, with the reason in the PR (never past 330, D5).");
      process.exitCode = 1;
    } else {
      console.log(`✓ ${label}: ${total.toFixed(1)} KB of JavaScript gzipped, within the ${BUDGET_KB[kind]} KB budget (${(BUDGET_KB[kind] - total).toFixed(1)} KB to spare).\n`);
    }
  }
  if (!process.env.SIZE_PATH) {
    console.log("Signed-in first visits to member pages (E43-S15):");
    for (const [path, who] of [...PAGES.map((p) => [p, true]), ...ADMIN_PAGES.map((p) => [p, "admin"])]) {
      const total = (await visit(who, false, path)).reduce((sum, { kb }) => sum + kb, 0);
      if (total > BUDGET_KB.member) {
        console.error(`✖ ${path} downloads ${total.toFixed(1)} KB of JavaScript gzipped, ${(total - BUDGET_KB.member).toFixed(1)} KB over the ${BUDGET_KB.member} KB budget.`);
        process.exitCode = 1;
      } else {
        // #1556: the room left on each page, so a page near its budget shows before a change tips it over
        console.log(`✓ ${total.toFixed(1).padStart(7)} KB  ${path.padEnd(32)} ${(BUDGET_KB.member - total).toFixed(1).padStart(5)} KB to spare`);
      }
    }
  }
  await browser.close();
} finally {
  node.kill();
  api.close();
}
