import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WORDS } from "./AuditLogPage";

// AL-1 (#1679): every action either backend records in the audit log has its label here (a new action ships with it)
const root = join(__dirname, "../../../..");
const backends = [join(root, "backend-rs/crates"), join(root, "backend/src/main/java")].filter((dir) => existsSync(dir));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "tests" || name === "test" ? [] : files(path);
    return /\.(rs|java)$/.test(name) ? [path] : [];
  });
}

/**
 * Codes built at runtime, by their prefix, and every value the backends give the rest: both decide a report as
 * "REPORT_" + outcome, outcome DISMISSED or ACTIONED (ReportService.decide, reports::decide). A new built code fails
 * the test until it's listed here.
 */
const BUILT: Record<string, string[]> = { REPORT_: ["REPORT_ACTIONED", "REPORT_DISMISSED"] };

const CODE = /"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"/;

/** Every action the backends record: literal or built, in a record call's arguments or an audit Entry's action. */
function recorded(): { codes: string[]; unknownPrefixes: string[] } {
  const codes = new Set<string>();
  const unknownPrefixes = new Set<string>();
  for (const file of backends.flatMap(files)) {
    const source = readFileSync(file, "utf8");
    // record(actor, "CODE", …) in Java, entry(…, "CODE", …) inside Rust's record call
    for (const call of source.matchAll(/audit::record\(|audit\.record\(|auditService\.record\(/g)) {
      const code = source.slice(call.index! + call[0].length, call.index! + call[0].length + 400).match(CODE);
      if (code) codes.add(code[1]!);
    }
    // Rust's audit::Entry { action: "CODE", … } built first and passed to record(conn, entry, now)
    for (const entry of source.matchAll(/audit::Entry\s*\{[^}]*?action:\s*"([A-Z][A-Z0-9_]+)"/g)) codes.add(entry[1]!);
    // codes built at runtime: "REPORT_" + outcome (Java), format!("REPORT_{outcome}") (Rust)
    // (just the prefix and one value: "COMMUNITY_{kind}:{id}" is a notice's dedup key, not an action)
    for (const built of source.matchAll(/"([A-Z][A-Z0-9]*_)"\s*\+|format!\("([A-Z][A-Z0-9]*_)\{[a-z_]+\}"\)/g)) {
      const prefix = built[1] ?? built[2]!;
      if (!/audit|record|action/i.test(source.slice(Math.max(0, built.index! - 300), built.index! + 300))) continue;
      if (BUILT[prefix]) BUILT[prefix]!.forEach((code) => codes.add(code)); else unknownPrefixes.add(prefix);
    }
  }
  return { codes: [...codes].sort(), unknownPrefixes: [...unknownPrefixes].sort() };
}

describe.skipIf(backends.length === 0)("the audit log's labels (AL-1, #1679)", () => {
  it("has one for every action the backends record, built ones included", () => {
    const { codes, unknownPrefixes } = recorded();
    expect(codes.length).toBeGreaterThan(30);
    expect(codes).toEqual(expect.arrayContaining(["PROFILE_PICTURE_REMOVED", "REPORT_ACTIONED", "REPORT_DISMISSED"]));
    expect(unknownPrefixes).toEqual([]);                          // a new built code: list its values in BUILT
    expect(codes.filter((code) => !WORDS[code])).toEqual([]);
  });
});
