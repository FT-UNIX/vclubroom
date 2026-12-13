import { describe, expect, it } from "vitest";

// #1137 (PT-18, IV2-2): every source file, so a new list can't bring back "an error reads as empty".
const sources = import.meta.glob(["/src/**/*.ts", "/src/**/*.tsx", "!/src/**/*.test.ts", "!/src/**/*.test.tsx"],
  { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/**
 * `const { data: things = [] } = useThings()` turns a failed load into an empty list, and the empty state then says
 * "No open reports". Keep the query and guard it with failedLoad before the empty check. Where empty is honestly fine
 * (picker options, an optional strip), say why in a `// load-state:` comment on the line or the one above.
 */
const DEFAULTED = /const \{ data: \w+ = (\[\]|\{\})[^}]*\} = use[A-Z]/g;

describe("failed loads never read as empty (#1137)", () => {
  it("has no query data defaulted to empty without a reason", () => {
    const offenders: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      const lines = source.split("\n");
      lines.forEach((line, i) => {
        DEFAULTED.lastIndex = 0;
        if (DEFAULTED.test(line) && !/load-state:/.test(line) && !/load-state:/.test(lines[i - 1] ?? "")) offenders.push(`${file}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
