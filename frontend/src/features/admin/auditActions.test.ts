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

/** The first SCREAMING_CASE string in each audit call's arguments: the action it records. */
function recorded(): string[] {
  const codes = new Set<string>();
  for (const file of backends.flatMap(files)) {
    const source = readFileSync(file, "utf8");
    for (const call of source.matchAll(/audit::record\(|audit\.record\(|auditService\.record\(/g)) {
      const code = source.slice(call.index! + call[0].length, call.index! + call[0].length + 400).match(/"([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)"/);
      if (code) codes.add(code[1]!);
    }
  }
  return [...codes].sort();
}

describe.skipIf(backends.length === 0)("the audit log's labels (AL-1, #1679)", () => {
  it("has one for every action the backends record", () => {
    const codes = recorded();
    expect(codes.length).toBeGreaterThan(30);
    expect(codes.filter((code) => !WORDS[code])).toEqual([]);
  });
});
