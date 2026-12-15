// #1659 (IP6-1, IP6-2): What's new shows a guarded line only when its keys are in SHIPPED (releaseNotes.ts). This checks
// SHIPPED against main instead of trusting a hand-kept list:
//   - "#N": shipped once every pull request for issue N has merged into main, and at least one has. A pull request is
//     "for" N when its branch names it (fix/E38-1405-reply-before-join) or its description says "Refs #N",
//     "Closes #N", "Fixes #N" or "Part of #N" at the start of a line. An open one means part of N is still to come.
//   - a key in PULL_REQUESTS ("#375"): shipped once that pull request has merged.
//   - a key in MARKERS ("#1405-server"): shipped once its code is in this checkout.
//   - "U-…" (an owner decision): not checkable; kept as SHIPPED has it.
// It fails when SHIPPED lists a key that hasn't shipped. A shipped key missing from SHIPPED is a warning on main (CI,
// pushes to main) and an error with --strict (the release lead, at the tag). --write rewrites SHIPPED to what shipped.
//
//   GH_TOKEN=… node scripts/check-shipped.mjs [--strict] [--write]      (from frontend/; needs the gh CLI)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const NOTES = new URL("../src/features/platform/releaseNotes.ts", import.meta.url);
const ROOT = new URL("../../", import.meta.url);

/** Keys a pull request can't show: the code that makes them true, by a pattern in these paths (git grep). */
const MARKERS = {
  // IP6-2: #1405's line needs the server's half too: the Rust message views mark quotes from before you joined
  "#1405-server": { paths: ["backend-rs/crates/areas/messages/src"], pattern: "before_you_joined" },
};

/** Keys that name a GitHub pull request, not an issue (release-notes-1-5.md wrote the pull request's number). */
const PULL_REQUESTS = {
  "#375": 375,                       // screen readers hear direct and group messages through one announcer queue
  "#1556": 693,                      // a faster first visit: the vendor file holds only what the first page loads
};

const args = new Set(process.argv.slice(2));
const strict = args.has("--strict");
const write = args.has("--write");

const source = readFileSync(NOTES, "utf8");
const listIn = (name) => {
  const match = source.match(new RegExp(`export const ${name}: readonly string\\[\\] = \\[([^\\]]*)\\]`));
  if (!match) throw new Error(`No ${name} list in releaseNotes.ts`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};
const guards = listIn("GUARDS");
const listed = listIn("SHIPPED");

function pullRequests() {
  const json = execFileSync("gh", ["pr", "list", "--base", "main", "--state", "all", "--limit", "2000",
    "--json", "number,state,headRefName,body"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(json);
}

/** The issue numbers a pull request is for. */
function issuesOf(pr) {
  const found = new Set();
  const branch = pr.headRefName.match(/(?:^|\/)E\d+(?:-S\d+)?-(\d{3,5})(?:-|$)/);
  if (branch) found.add(Number(branch[1]));
  for (const m of (pr.body ?? "").matchAll(/^\s*(?:Refs|Closes|Fixes|Part of)\s+((?:#\d+[\s,]*(?:and\s+)?)+)/gim)) {
    for (const n of m[1].matchAll(/#(\d+)/g)) found.add(Number(n[1]));
  }
  return found;
}

function markerShipped({ paths, pattern }) {
  for (const path of paths) if (!existsSync(new URL(path, ROOT))) return false;
  try {
    execFileSync("git", ["grep", "-q", "-E", pattern, "--", ...paths], { cwd: ROOT });
    return true;
  } catch {
    return false;
  }
}

const prs = pullRequests();
const byIssue = new Map();
for (const pr of prs) {
  for (const issue of issuesOf(pr)) {
    const seen = byIssue.get(issue) ?? { merged: [], open: [] };
    if (pr.state === "MERGED") seen.merged.push(pr.number);
    else if (pr.state === "OPEN") seen.open.push(pr.number);
    byIssue.set(issue, seen);
  }
}

const rows = [];
for (const key of guards) {
  if (key.startsWith("U-")) { rows.push({ key, shipped: listed.includes(key), why: "an owner decision: kept as listed" }); continue; }
  if (PULL_REQUESTS[key]) {
    const pr = prs.find((p) => p.number === PULL_REQUESTS[key]);
    rows.push({ key, shipped: pr?.state === "MERGED", why: `pull request #${PULL_REQUESTS[key]}: ${pr?.state?.toLowerCase() ?? "not found"}` });
    continue;
  }
  if (MARKERS[key]) { rows.push({ key, shipped: markerShipped(MARKERS[key]), why: `code: ${MARKERS[key].pattern}` }); continue; }
  const issue = Number(key.match(/^#(\d+)$/)?.[1]);
  if (!issue) { rows.push({ key, shipped: false, why: "not a #N key and no marker" }); continue; }
  const { merged = [], open = [] } = byIssue.get(issue) ?? {};
  const shipped = merged.length > 0 && open.length === 0;
  const prList = (list) => list.map((n) => `#${n}`).join(", ");
  rows.push({ key, shipped, why: merged.length === 0 ? "no merged pull request" : open.length
    ? `merged ${prList(merged)}, still open ${prList(open)}` : `merged ${prList(merged)}` });
}

const wrong = rows.filter((r) => !r.shipped && listed.includes(r.key));
const missing = rows.filter((r) => r.shipped && !listed.includes(r.key));
for (const r of rows) console.log(`${r.shipped ? "✓" : "·"} ${r.key.padEnd(14)} ${listed.includes(r.key) ? "in SHIPPED " : "           "} ${r.why}`);

if (write) {
  const next = rows.filter((r) => r.shipped).map((r) => r.key);
  // as GUARDS is laid out: two spaces in, lines up to 120 characters
  const lines = [];
  for (const key of next.map((k) => JSON.stringify(k) + ",")) {
    if (lines.length && lines.at(-1).length + key.length + 1 <= 118) lines[lines.length - 1] += ` ${key}`;
    else lines.push(key);
  }
  const updated = source.replace(/export const SHIPPED: readonly string\[\] = \[[^\]]*\]/,
    `export const SHIPPED: readonly string[] = [\n${lines.map((l) => `  ${l}`).join("\n")}\n]`);
  writeFileSync(NOTES, updated);
  console.log(`SHIPPED is now: ${next.join(", ")}`);
  process.exit(0);
}

let failed = false;
for (const r of wrong) { console.error(`✖ SHIPPED lists ${r.key}, which hasn't shipped (${r.why})`); failed = true; }
for (const r of missing) {
  const line = `${r.key} has shipped (${r.why}) but isn't in SHIPPED`;
  if (strict) { console.error(`✖ ${line}`); failed = true; }
  else console.log(process.env.GITHUB_ACTIONS ? `::warning title=What's new::${line}` : `! ${line}`);
}
if (failed) {
  console.error("Run node scripts/check-shipped.mjs --write to set SHIPPED from main, and commit it.");
  process.exit(1);
}
console.log(strict ? "SHIPPED matches main." : "Nothing in SHIPPED that hasn't shipped.");
