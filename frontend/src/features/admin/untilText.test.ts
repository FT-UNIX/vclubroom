import { describe, expect, it } from "vitest";
import { untilText } from "./untilText";

describe("untilText (#1206)", () => {
  const now = new Date("2026-12-13T15:00:00Z");                      // Sun 13 Dec, Lisbon

  it("says tomorrow the day before the deadline, in Lisbon's calendar", () => {
    expect(untilText(new Date("2026-12-14T10:00:00Z"), now)).toBe("Until tomorrow");
    expect(untilText(new Date("2026-12-14T23:30:00Z"), now)).toBe("Until tomorrow");      // Lisbon is UTC+0 in winter
    expect(untilText(new Date("2026-12-15T00:30:00Z"), now)).toBe("Until Tue 15 Dec");
  });

  it("says today, and a date further out", () => {
    expect(untilText(new Date("2026-12-13T22:00:00Z"), now)).toBe("Until today");
    expect(untilText(new Date("2026-12-17T10:00:00Z"), now)).toBe("Until Thu 17 Dec");
  });

  it("crosses a month end", () => {
    expect(untilText(new Date("2027-01-01T10:00:00Z"), new Date("2026-12-31T10:00:00Z"))).toBe("Until tomorrow");
  });
});
