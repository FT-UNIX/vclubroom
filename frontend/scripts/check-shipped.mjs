// #1659 (IP6-1, IP6-2): What's new shows a guarded line only when its keys are in SHIPPED (releaseNotes.ts), and so
// does /privacy (privacyText.ts' own SHIPPED, #1737). This checks both SHIPPED lists against main instead of trusting
// hand-kept ones. What's new's keys are its GUARDS; /privacy's are every key its lines name in `needs` or `unless`.
//   - "#N": shipped once every pull request for issue N has merged into main, and at least one has. A pull request is
//     "for" N when its branch names it (fix/E38-1405-reply-before-join) or its description says "Refs #N",
//     "Closes #N", "Fixes #N" or "Part of #N" at the start of a line. An open one means part of N is still to come.
//   - a key in PULL_REQUESTS ("#375"): shipped once that pull request has merged.
//   - a key in MARKERS ("#1405-server"): shipped once its code is in this checkout.
//   - "U-…" (an owner decision): not checkable; kept as SHIPPED has it.
// It fails when a SHIPPED lists a key that hasn't shipped. A shipped key missing from SHIPPED is a warning on main (CI,
// pushes to main) and an error with --strict (the release lead, at the tag). --write rewrites both to what shipped.
//
//   GH_TOKEN=… node scripts/check-shipped.mjs [--strict] [--write]      (from frontend/; needs the gh CLI)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const ROOT = new URL("../../", import.meta.url);

/** The lists kept from main: where each lives, and which keys it can name. */
const keysIn = (pattern) => (source) => [...new Set([...source.matchAll(pattern)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((k) => k[1])))];
const LISTS = [
  { name: "What's new", file: new URL("../src/features/platform/releaseNotes.ts", import.meta.url),
    keys: keysIn(/export const GUARDS: readonly string\[\] = \[([^\]]*)\]/g) },
  // #1737 (SU-3): /privacy's guarded lines
  { name: "/privacy", file: new URL("../src/features/platform/privacyText.ts", import.meta.url),
    keys: keysIn(/\b(?:needs|unless): \[([^\]]*)\]/g) },
];

/** Keys a pull request can't show: the code that makes them true, by a pattern in these paths (git grep). */
const MARKERS = {
  // IP6-2: #1405's line needs the server's half too: the Rust message views mark quotes from before you joined
  "#1405-server": { paths: ["backend-rs/crates/areas/messages/src"], pattern: "before_you_joined" },
  // "#1140-server" has no marker yet: #1140's server half (expiry enforced on every personal token) is still to come, so
  // "Personal tokens expire" stays hidden until a marker for it lands here with that code
  // /privacy's PV-2: the 1-year audit log purge runs on the Rust backend (Java-off is in 1.5.0)
  "PV-2": { paths: ["backend-rs/crates/areas/admin/src/audit_log.rs"], pattern: "fn prune_periodically" },
};

/** Keys that name a GitHub pull request, not an issue (release-notes-1-5.md wrote the pull request's number). */
const PULL_REQUESTS = {
  "#375": 375,                       // screen readers hear direct and group messages through one announcer queue
  "#1556": 693,                      // a faster first visit: the vendor file holds only what the first page loads
};

const args = new Set(process.argv.slice(2));
const strict = args.has("--strict");
const write = args.has("--write");

const SHIPPED_LIST = /export const SHIPPED: readonly string\[\] = \[([^\]]*)\]/;
for (const list of LISTS) {
  list.source = readFileSync(list.file, "utf8");
  const match = list.source.match(SHIPPED_LIST);
  if (!match) throw new Error(`No SHIPPED list in ${list.file.pathname}`);
  list.listed = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  list.guards = list.keys(list.source);
}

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

/** Whether a key has shipped, and why; `listed` only for owner decisions, which no check can see. */
function verdict(key, listed) {
  if (key.startsWith("U-")) return { key, shipped: listed.includes(key), why: "an owner decision: kept as listed" };
  if (PULL_REQUESTS[key]) {
    const pr = prs.find((p) => p.number === PULL_REQUESTS[key]);
    return { key, shipped: pr?.state === "MERGED", why: `pull request #${PULL_REQUESTS[key]}: ${pr?.state?.toLowerCase() ?? "not found"}` };
  }
  if (MARKERS[key]) return { key, shipped: markerShipped(MARKERS[key]), why: `code: ${MARKERS[key].pattern}` };
  const issue = Number(key.match(/^#(\d+)$/)?.[1]);
  if (!issue) return { key, shipped: false, why: "not a #N key and no marker" };
  const { merged = [], open = [] } = byIssue.get(issue) ?? {};
  const shipped = merged.length > 0 && open.length === 0;
  const prList = (list) => list.map((n) => `#${n}`).join(", ");
  return { key, shipped, why: merged.length === 0 ? "no merged pull request" : open.length
    ? `merged ${prList(merged)}, still open ${prList(open)}` : `merged ${prList(merged)}` };
}

let failed = false;
for (const list of LISTS) {
  const rows = list.guards.map((key) => verdict(key, list.listed));
  console.log(`\n${list.name} (${list.file.pathname.split("/").pop()})`);
  for (const r of rows) console.log(`${r.shipped ? "✓" : "·"} ${r.key.padEnd(14)} ${list.listed.includes(r.key) ? "in SHIPPED " : "           "} ${r.why}`);

  if (write) {
    const next = rows.filter((r) => r.shipped).map((r) => r.key);
    // as GUARDS is laid out: two spaces in, lines up to 120 characters
    const lines = [];
    for (const key of next.map((k) => JSON.stringify(k) + ",")) {
      if (lines.length && lines.at(-1).length + key.length + 1 <= 118) lines[lines.length - 1] += ` ${key}`;
      else lines.push(key);
    }
    const body = lines.length ? `\n${lines.map((l) => `  ${l}`).join("\n")}\n` : "";
    writeFileSync(list.file, list.source.replace(SHIPPED_LIST, `export const SHIPPED: readonly string[] = [${body}]`));
    console.log(`SHIPPED is now: ${next.join(", ") || "(empty)"}`);
    continue;
  }

  // a key SHIPPED names that no line can (a typo, or a line since removed) is wrong too
  const unknown = list.listed.filter((key) => !list.guards.includes(key));
  for (const key of unknown) { console.error(`✖ ${list.name}: SHIPPED lists ${key}, which no line names`); failed = true; }
  for (const r of rows.filter((r) => !r.shipped && list.listed.includes(r.key))) {
    console.error(`✖ ${list.name}: SHIPPED lists ${r.key}, which hasn't shipped (${r.why})`);
    failed = true;
  }
  for (const r of rows.filter((r) => r.shipped && !list.listed.includes(r.key))) {
    const line = `${r.key} has shipped (${r.why}) but isn't in ${list.name}'s SHIPPED`;
    if (strict) { console.error(`✖ ${line}`); failed = true; }
    else console.log(process.env.GITHUB_ACTIONS ? `::warning title=${list.name}::${line}` : `! ${line}`);
  }
}
if (write) process.exit(0);
if (failed) {
  console.error("Run node scripts/check-shipped.mjs --write to set SHIPPED from main, and commit it.");
  process.exit(1);
}
console.log(strict ? "\nBoth SHIPPED lists match main." : "\nNothing in a SHIPPED list that hasn't shipped.")
