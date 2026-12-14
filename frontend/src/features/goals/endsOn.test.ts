import { describe, expect, it } from "vitest";
import { clubToday, formatClubDay } from "./endsOn";

describe("club days (GL-1)", () => {
  it("names the year only when it isn't this one", () => {
    expect(formatClubDay("2027-01-15", "2026-12-20")).toBe("Fri 15 Jan 2027");
  });

  it("counts 01:00 Lisbon as the evening before (the club day ends at 4 a.m.)", () => {
    expect(clubToday(new Date("2027-01-15T01:00:00Z"))).toBe("2027-01-14");
    expect(clubToday(new Date("2027-01-15T04:30:00Z"))).toBe("2027-01-15");
  });
});
