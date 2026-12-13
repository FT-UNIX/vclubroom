import { describe, expect, it } from "vitest";
import { clubToday, endsLine, formatClubDay } from "./endsOn";

describe("a goal's end (GO-2, #1375)", () => {
  it("says the days left, today, or when it ended", () => {
    expect(endsLine("2027-01-15", "2027-01-03")).toBe("Ends Fri 15 Jan · 12 days left");
    expect(endsLine("2027-01-04", "2027-01-03")).toBe("Ends Mon 4 Jan · 1 day left");
    expect(endsLine("2027-01-15", "2027-01-15")).toBe("Ends today");
    expect(endsLine("2027-01-15", "2027-01-16")).toBe("Ended on Fri 15 Jan");
    expect(endsLine(null, "2027-01-16")).toBeNull();
  });

  it("names the year only when it isn't this one", () => {
    expect(formatClubDay("2027-01-15", "2026-12-20")).toBe("Fri 15 Jan 2027");
  });

  it("counts 01:00 Lisbon as the evening before (the club day ends at 4 a.m.)", () => {
    expect(clubToday(new Date("2027-01-15T01:00:00Z"))).toBe("2027-01-14");
    expect(clubToday(new Date("2027-01-15T04:30:00Z"))).toBe("2027-01-15");
  });
});
