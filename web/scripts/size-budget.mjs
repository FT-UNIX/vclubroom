// E43-S02 (plan D5): fails the build when the JavaScript a cold first visit downloads, gzipped, as Chromium receives it
// from the production build, grows past the budget. The SPA's script (frontend/scripts/size-budget.mjs) counts its
// entry files; this one counts what the browser actually fetches, lazy chunks included, which is what a person waits for.
// Until signed-in Home moves here (E43-S03…S06), it measures the page at SIZE_PATH ("/" by default).
//
//   npm run build && npm run size       Chromium: CHROMIUM_PATH, else Playwright's own (npx playwright install chromium)
import { spawn } from "node:child_process";
import { cpSync, existsSync } from "node:fs";
import { chromium } from "@playwright/test";

const BUDGET_KB = 330;                       // D5: under the 340 KB the SPA's signed-in Home really downloads (E43-S01)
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

const node = spawn(process.execPath, [server.pathname], { env: { ...process.env, PORT: String(PORT), HOSTNAME: "127.0.0.1" }, stdio: "ignore" });
try {
  for (let i = 0; ; i++) {                   // up within 15 s
    try { if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break; } catch { /* not yet */ }
    if (i === 60) throw new Error("the server didn't start");
    await new Promise((ok) => setTimeout(ok, 250));
  }
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const page = await browser.newPage();
  const scripts = [];
  page.on("requestfinished", async (request) => {
    if (request.resourceType() !== "script") return;
    scripts.push((async () => ({ file: new URL(request.url()).pathname, kb: (await request.sizes()).responseBodySize / 1024 }))());
  });
  await page.goto(`http://127.0.0.1:${PORT}${PATH}`, { waitUntil: "networkidle" });
  const sizes = await Promise.all(scripts);
  await browser.close();
  for (const { file, kb } of sizes.sort((a, b) => b.kb - a.kb)) console.log(`${kb.toFixed(1).padStart(7)} KB  ${file}`);
  const total = sizes.reduce((sum, { kb }) => sum + kb, 0);
  if (total > BUDGET_KB) {
    console.error(`✖ A first visit to ${PATH} downloads ${total.toFixed(1)} KB of JavaScript gzipped, ${(total - BUDGET_KB).toFixed(1)} KB over the ${BUDGET_KB} KB budget.`);
    console.error("  Load the new code with its route or on demand (next/dynamic), or raise BUDGET_KB in web/scripts/size-budget.mjs on purpose.");
    process.exitCode = 1;
  } else {
    console.log(`✓ First visit to ${PATH}: ${total.toFixed(1)} KB of JavaScript gzipped, within the ${BUDGET_KB} KB budget.`);
  }
} finally {
  node.kill();
}
