// E21-S01-T4: fails the build when what every first visit downloads (index.html's scripts, preloads and styles,
// gzipped) grows past the budget, so the gains of E21 don't creep back. Run after `vite build`: npm run size.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const BUDGET_KB = 260;                       // the shell was 251 KB with E21-S01; raise it on purpose, in the PR that needs it
const dist = new URL("../dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const files = [...new Set([...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
if (files.length === 0) {
  console.error("✖ No scripts or styles found in dist/index.html: run vite build first.");
  process.exit(1);
}
const sizes = files.map((file) => ({ file, kb: gzipSync(readFileSync(new URL(file, dist)), { level: 9 }).length / 1024 }));
for (const { file, kb } of sizes.sort((a, b) => b.kb - a.kb)) console.log(`${kb.toFixed(1).padStart(7)} KB  ${file}`);
const total = sizes.reduce((sum, { kb }) => sum + kb, 0);
if (total > BUDGET_KB) {
  console.error(`✖ The first visit downloads ${total.toFixed(1)} KB gzipped, ${(total - BUDGET_KB).toFixed(1)} KB over the ${BUDGET_KB} KB budget.`);
  console.error("  Load the new code with its route or on demand (import()), or raise BUDGET_KB in scripts/size-budget.mjs on purpose.");
  process.exit(1);
}
console.log(`✓ First visit: ${total.toFixed(1)} KB gzipped, within the ${BUDGET_KB} KB budget.`);
