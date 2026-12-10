import { describe, expect, it } from "vitest";
import { findings } from "./log-gate";

describe("the e2e run's log gate (E43-S18)", () => {
  it("passes a quiet log, and ignores blank lines and colours", () => {
    expect(findings("\n\n")).toEqual([]);
  });

  it("reports every other line, colours removed: warnings, errors, a restart", () => {
    const log = "\x1b[33m⚠\x1b[39m Dynamic server usage\n ⨯ Error: invariant\n▲ Next.js 16.5.1\nPublic data for a page failed\n";
    expect(findings(log)).toEqual(["⚠ Dynamic server usage", " ⨯ Error: invariant", "▲ Next.js 16.5.1", "Public data for a page failed"]);
  });

  it("lets allowed lines through", () => {
    expect(findings("expected line\nsurprise\n", [/^expected/])).toEqual(["surprise"]);
  });
});

describe("windows a test allows lines in (#828)", () => {
  const log = [
    "2026-12-10T10:00:00.500000000Z API timeout: GET /api/me after 2000 ms",
    "2026-12-10T10:00:05.000000000Z API timeout: GET /api/me after 2000 ms",
    "2026-12-10T10:00:01.000000000Z ⚠ something else",
  ].join("\n");
  const window = { rule: /^API timeout: /, from: new Date("2026-12-10T10:00:00Z"), to: new Date("2026-12-10T10:00:02Z") };

  it("allows the rule inside the window only, and nothing else in it; timestamps are left out of what it reports", () => {
    expect(findings(log, [], [window])).toEqual(["API timeout: GET /api/me after 2000 ms", "⚠ something else"]);
  });

  it("reports everything without windows", () => {
    expect(findings(log)).toHaveLength(3);
  });
});
