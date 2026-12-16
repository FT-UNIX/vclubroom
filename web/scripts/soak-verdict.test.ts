import { describe, expect, it } from "vitest";
import { growthPerHour, samples, usedMb, verdict, WARM_UP_S } from "./soak-verdict.mjs";
import { SeedError, totp, writeSeed } from "./soak-seed.mjs";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A stats log: a line every 30 s for `hours`, memory from `mb(seconds)`. */
const log = (hours: number, mb: (t: number) => number) =>
  Array.from({ length: Math.floor((hours * 3600) / 30) }, (_, i) => `${1_700_000_000 + i * 30},${mb(i * 30).toFixed(1)}MiB / 256MiB`).join("\n");

describe("the soak's verdict (#829)", () => {
  it("reads docker stats' memory in MB", () => {
    expect(usedMb("123.4MiB / 256MiB")).toBe(123.4);
    expect(usedMb("1.5GiB / 2GiB")).toBe(1536);
    expect(usedMb("512KiB / 256MiB")).toBe(0.5);
    expect(usedMb("?")).toBeNull();
  });

  it("passes a flat line after the warm-up, whatever the warm-up did", () => {
    const flat = samples(log(6, (t) => (t < WARM_UP_S ? 80 + t / 60 : 140 + Math.sin(t / 300) * 3)));
    const result = verdict(flat, 0, false);
    expect(result.pass).toBe(true);
    expect(Math.abs(result.growth!)).toBeLessThan(1);
    expect(result.peak).toBeGreaterThan(140);
  });

  it("fails 10 MB an hour or more of growth, a restart, or an OOM kill", () => {
    const leaking = samples(log(6, (t) => 120 + (12 * t) / 3600));
    expect(growthPerHour(leaking)).toBeCloseTo(12, 0);
    expect(verdict(leaking, 0, false).pass).toBe(false);
    const flat = samples(log(6, () => 130));
    expect(verdict(flat, 1, false).reasons).toEqual(["it restarted 1 time"]);
    expect(verdict(flat, 0, true).reasons).toEqual(["it was killed for memory (OOM)"]);
  });

  it("can't pass a run too short to measure growth, and skips unreadable lines", () => {
    expect(verdict(samples(log(0.25, () => 100)), 0, false).reasons).toEqual(["too few samples after the warm-up to tell"]);
    expect(samples("1700000000,?\n1700000030,100MiB / 256MiB")).toEqual([[0, 100]]);
  });

  it("makes the admin's second-factor code as authenticators do (RFC 6238's SHA-1 test vector)", () => {
    // RFC 6238 appendix B: the key "12345678901234567890", at 59 s, 8 digits 94287082 (6 digits: 287082)
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe("287082");
  });

  it("hands the session over in a new 0600 file, never reused, quoted for the shell (#907)", () => {
    const dir = mkdtempSync(join(tmpdir(), "soak-seed-"));
    try {
      const file = join(dir, ".seed.env");
      writeSeed(file, { SOAK_COOKIE_NAME: "SESSION", SOAK_SESSION: "YWJj+/d==", SOAK_CLUB: "soak-club" });
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, "utf8")).toBe("SOAK_COOKIE_NAME='SESSION' SOAK_SESSION='YWJj+/d==' SOAK_CLUB='soak-club'\n");
      expect(() => writeSeed(file, { SOAK_CLUB: "again" })).toThrow();          // an existing file is refused
      expect(() => writeSeed(join(dir, "other"), { SOAK_SESSION: "it's" })).toThrow(/a quote/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says a failure in fixed words, the step and the status only (#907)", () => {
    expect(new SeedError("logging in as the admin was refused", 401).message).toBe("logging in as the admin was refused (HTTP 401)");
    expect(new SeedError("the club's default space never came").message).toBe("the club's default space never came");
  });
});
