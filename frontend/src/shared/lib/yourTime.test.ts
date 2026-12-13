import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceTimeZone, differsFromLisbon, formatLisbonClock, formatYourTime } from "./yourTime";

// 19 Dec 2026 is winter: Lisbon is UTC+0, the Azores UTC-1, London the same as Lisbon
const AT = "2026-12-19T19:00:00Z";
const LATE = "2026-12-19T00:30:00Z";

describe("the one time formatter (TZ-1 to TZ-4, #1325)", () => {
  it("adds your time in brackets only when it differs", () => {
    expect(formatYourTime(AT, "Atlantic/Azores")).toBe("19:00 Lisbon (18:00 your time)");
    expect(formatYourTime(AT, null)).toBe("19:00");
    expect(formatYourTime(AT, "Europe/Lisbon")).toBe("19:00");
    expect(formatYourTime(AT, "Europe/London")).toBe("19:00");                 // same clock, other name
  });

  it("names the day when your time falls on another one (TZ-2)", () => {
    expect(formatYourTime(LATE, "Atlantic/Azores", { day: true })).toBe("Sat 19 Dec, 00:30 Lisbon (Fri 18 Dec, 23:30 your time)");
    expect(formatYourTime(LATE, "Atlantic/Azores")).toBe("00:30 Lisbon (Fri 18 Dec, 23:30 your time)");
    expect(formatYourTime(AT, "Atlantic/Azores", { day: true })).toBe("Sat 19 Dec, 19:00 Lisbon (Sat 19 Dec, 18:00 your time)");
  });

  it("says Lisbon time in text sent outside the app when the clocks match", () => {
    expect(formatYourTime(AT, null, { outside: true })).toBe("19:00 (Lisbon time)");
    expect(formatYourTime(AT, "Atlantic/Azores", { outside: true })).toBe("19:00 Lisbon (18:00 your time)");
  });

  it("keeps fixed Lisbon clocks in Lisbon, labelled only when your time differs (TZ-4)", () => {
    expect(formatLisbonClock("2026-12-20T04:00:00Z", "Atlantic/Azores")).toBe("04:00 Lisbon (03:00 your time)");
    expect(formatLisbonClock("2026-12-20T04:00:00Z", null)).toBe("04:00");
  });

  it("compares clocks, not names", () => {
    expect(differsFromLisbon(AT, "Europe/London")).toBe(false);
    expect(differsFromLisbon("2026-07-01T12:00:00Z", "Europe/London")).toBe(false);   // both on summer time
    expect(differsFromLisbon(AT, "Europe/Paris")).toBe(true);
  });
});

describe("a zone this browser can't format (TZ-2: \"Europe/Kyiv\" on an older ICU)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows Lisbon only, and never throws", () => {
    expect(() => formatYourTime(AT, "Not/AZone")).not.toThrow();
    expect(formatYourTime(AT, "Not/AZone")).toBe("19:00");
    expect(formatYourTime(AT, "Not/AZone", { outside: true })).toBe("19:00 (Lisbon time)");
    expect(formatLisbonClock(AT, "Not/AZone")).toBe("19:00");
    expect(differsFromLisbon(AT, "Not/AZone")).toBe(false);
  });

  it("isn't taken as the device's zone", () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "Not/AZone" } as never);
    expect(deviceTimeZone()).toBe("Europe/Lisbon");
  });
});
