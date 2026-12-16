import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * PT-28 (#1233, IV3-2): dates.ts is the one door for printing a date or a time, so every one is in Lisbon time, en-GB,
 * 24-hour, "Sep" and never "Sept", with the year only when it isn't this year. A date formatter anywhere else in either
 * app fails here; add a helper to dates.ts instead.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app", "web/server"];
const FORMATTER = /\bnew Intl\.DateTimeFormat\b|\.toLocale(?:Date|Time)String\(|\.toLocaleString\([^)]*timeZone/;
const DOOR = "frontend/src/shared/lib/dates.ts";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "e2e" || entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("dates.ts is the one door for dates (PT-28)", () => {
  it("has no date or time formatter outside dates.ts", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const path of sources(join(repo, root))) {
        if (relative(repo, path) === DOOR) continue;
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          if (FORMATTER.test(line) && !/^\s*(\/\/|\*)/.test(line)) found.push(`${relative(repo, path)}:${i + 1}`);
        });
      }
    }
    expect(found).toEqual([]);
  });
});
