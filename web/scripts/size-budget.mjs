// E43-S02 (plan D5): fails the build when the JavaScript a cold first visit downloads, gzipped, as Chromium receives it
// from the production build, grows past the budget. The SPA's script (frontend/scripts/size-budget.mjs) counts its
// entry files; this one counts what the browser actually fetches, lazy chunks included, which is what a person waits for.
// It measures two cold first visits to SIZE_PATH ("/" by default): signed in (Home), which is what D5 budgets, and a
// visitor's (the landing page).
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
const BUDGET_KB = { member: 260, visitor: 240 };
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

// A stand-in API: /api/me knows the session cookie the signed-in visit carries and answers 401 without it; everything
// else is 404. The server renders what each visit gets without a backend (the pages that need data load it in the
// browser, and fail quietly).
const SESSION = "size-check";
const ME = { id: "u-size", login: "dana", displayName: "Dana Costa", roles: [], platformRoles: [] };
const api = createServer((request, response) => {
  const me = request.url === "/api/me" || request.url?.startsWith("/api/me?");
  const signedIn = (request.headers.cookie ?? "").includes(`SESSION=${SESSION}`);
  response.writeHead(me ? (signedIn ? 200 : 401) : 404, { "content-type": "application/json" });
  response.end(me && signedIn ? JSON.stringify(ME) : "{}");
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
  async function visit(member, prefetch) {
    const context = await browser.newContext();
    if (member) await context.addCookies([{ name: "SESSION", value: SESSION, url: `http://127.0.0.1:${PORT}` }]);
    const page = await context.newPage();
    if (!prefetch) await page.route("**/*", (route) => route.request().headers()["next-router-prefetch"] ? route.abort() : route.continue());
    const scripts = [];
    page.on("requestfinished", async (request) => {
      if (request.resourceType() !== "script") return;
      scripts.push((async () => ({ file: new URL(request.url()).pathname, kb: (await request.sizes()).responseBodySize / 1024 }))());
    });
    await page.goto(`http://127.0.0.1:${PORT}${PATH}`, { waitUntil: "networkidle" });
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
      console.log(`✓ ${label}: ${total.toFixed(1)} KB of JavaScript gzipped, within the ${BUDGET_KB[kind]} KB budget.\n`);
    }
  }
  await browser.close();
} finally {
  node.kill();
  api.close();
}
