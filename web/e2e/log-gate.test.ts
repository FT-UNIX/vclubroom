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
