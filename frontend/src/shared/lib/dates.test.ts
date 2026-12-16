import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  campusDayEnd, dayInputText, formatDate, parseDayInput, parseTimeInput, formatDateTime, formatDayMonth, formatDayMonthYear, formatMonthTitle, formatRelative, formatTime, fromLisbonInput,
  isLisbonToday, isLisbonTomorrow, lisbonDayEnd, lisbonDayStart, setDateClock, toLisbonInput,
} from "./dates";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));
afterEach(() => setDateClock(null));

describe("dates (Europe/Lisbon)", () => {
  it("shows Lisbon summer time (UTC+1) before the clocks change on 25 Oct 2026", () => {
    expect(formatDateTime("2026-10-19T09:30:00Z")).toBe("Mon 19 Oct, 10:30");
    expect(formatDate("2026-10-19T23:30:00Z")).toBe("Tue 20 Oct");   // already the next day in Lisbon
  });

  it("writes PT-28's dates: a weekday, the year only when it isn't this year, three-letter months (IV3-1, IV3-2)", () => {
    expect(formatDate("2027-01-12T10:00:00Z")).toBe("Tue 12 Jan 2027");
    expect(formatDateTime("2025-09-03T17:00:00Z")).toBe("Wed 3 Sep 2025, 18:00");
    expect(formatDate("2026-09-21T10:00:00Z")).toBe("Mon 21 Sep");                   // never "Sept"
    expect(formatDayMonth("2026-09-21T10:00:00Z")).toBe("21 Sep");
    expect(formatDayMonthYear("2026-09-21T10:00:00Z")).toBe("21 Sep 2026");
    expect(formatMonthTitle("2026-09-21T10:00:00Z")).toBe("September 2026");
    expect(formatTime("2026-12-14T23:05:00Z")).toBe("23:05");                          // 24-hour
  });

  it("reads today, tomorrow and a day's ends in Lisbon, whatever the device's zone", () => {
    expect(isLisbonToday("2026-12-14T23:30:00Z")).toBe(true);
    expect(isLisbonTomorrow("2026-12-15T00:30:00Z")).toBe(true);
    expect(lisbonDayStart("2026-10-20")).toBe("2026-10-19T23:00:00.000Z");             // summer: UTC+1
    expect(lisbonDayEnd("2026-12-08")).toBe("2026-12-08T23:59:59.999Z");
  });

  it("ends the campus day at 04:00 Lisbon: tonight's, or this morning's while it's still the night (CA)", () => {
    expect(campusDayEnd(new Date("2026-12-14T18:00:00Z"))).toBe("2026-12-15T04:00:00.000Z");
    expect(campusDayEnd(new Date("2026-12-15T02:30:00Z"))).toBe("2026-12-15T04:00:00.000Z");
    expect(campusDayEnd(new Date("2026-07-14T18:00:00Z"))).toBe("2026-07-15T03:00:00.000Z");    // summer: UTC+1
  });

  it("shows Lisbon winter time (UTC+0) after the change", () => {
    expect(formatTime("2026-11-02T09:30:00Z")).toBe("09:30");
  });

  it("formats relative times", () => {
    const now = new Date("2026-10-19T12:00:00Z");
    expect(formatRelative("2026-10-19T11:59:50Z", now)).toBe("now");
    expect(formatRelative("2026-10-19T11:55:00Z", now)).toBe("5 min ago");
    expect(formatRelative("2026-10-19T09:30:00Z", now)).toBe("2 h ago");
    expect(formatRelative("2026-10-18T12:00:00Z", now)).toBe("yesterday");
    expect(formatRelative("2026-10-16T12:00:00Z", now)).toBe("3 days ago");
    expect(formatRelative("2026-10-12T12:00:00Z", now)).toBe("Mon 12 Oct");            // 7 days on: the date (PT-28)
    expect(formatRelative("2026-10-19T14:00:00Z", now)).toBe("Mon 19 Oct, 15:00");     // the future: absolute
  });

  it("reads and writes datetime inputs in Lisbon time, whatever the browser's zone", () => {
    expect(toLisbonInput("2026-10-23T17:00:00Z")).toBe("2026-10-23T18:00");
    expect(fromLisbonInput("2026-10-23T18:00")).toBe("2026-10-23T17:00:00.000Z");      // summer: UTC+1
    expect(fromLisbonInput("2026-12-01T18:00")).toBe("2026-12-01T18:00:00.000Z");      // winter: UTC+0
    expect(fromLisbonInput("2026-10-25T03:00")).toBe("2026-10-25T03:00:00.000Z");      // just after the change
  });
});

describe("formatListTime (E58-S06)", () => {
  const now = new Date("2026-12-08T22:30:00Z");                           // a Tuesday
  it("is short: the time today, then Yesterday, the weekday, the date", async () => {
    const { formatListTime } = await import("./dates");
    expect(formatListTime("2026-12-08T22:19:00Z", now)).toBe("22:19");
    expect(formatListTime("2026-12-07T09:00:00Z", now)).toBe("Yesterday");
    expect(formatListTime("2026-12-05T09:00:00Z", now)).toBe("Sat");
    expect(formatListTime("2026-12-01T09:00:00Z", now)).toBe("1 Dec");
    expect(formatListTime("2025-12-01T09:00:00Z", now)).toBe("1 Dec 2025");
  });
});

describe("typed dates and times (R8C-7)", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  it("reads a date day first, in the ways people type it", () => {
    for (const typed of ["19/10", "19-10", "19-10-2026", "19.10.26", "19 Oct", "19 october 2026", "Mon 19 Oct", "2026-10-19", "19 out", "19 de outubro"]) {
      expect(parseDayInput(typed, now), typed).toBe("2026-10-19");
    }
    expect(parseDayInput("3/9", now)).toBe("2026-09-03");
    expect(parseDayInput("19 Oct 2027", now)).toBe("2027-10-19");
    expect(parseDayInput("5 mar", now)).toBe("2026-03-05");                       // "mar" is March in both                        // 3 September, never 9 March
    expect(parseDayInput("31/02", now)).toBeNull();
    expect(parseDayInput("19 Octember", now)).toBeNull();
    expect(parseDayInput("tomorrow", now)).toBeNull();
    expect(dayInputText("2026-10-19")).toBe("19/10/2026");
  });

  it("in a field that only takes the future, a day without a year that has passed is next year's (DF-4, #1815)", () => {
    const today = "2026-12-14";
    expect(parseDayInput("19/10", now, today)).toBe("2027-10-19");              // passed this year: next year's
    expect(parseDayInput("19 Oct", now, today)).toBe("2027-10-19");
    expect(parseDayInput("20/12", now, today)).toBe("2026-12-20");              // still to come: this year's
    expect(parseDayInput("14/12", now, today)).toBe("2026-12-14");              // today counts
    expect(parseDayInput("19/10/2026", now, today)).toBe("2026-10-19");         // a typed year is kept (the field says why)
    expect(parseDayInput("19/10", now, "2026-12-15T09:00")).toBe("2027-10-19"); // a min with a time reads its day
    expect(parseDayInput("29/02", new Date("2027-03-01T12:00:00Z"), "2027-03-01")).toBe("2028-02-29");   // its next one
    expect(parseDayInput("31/02", now, today)).toBeNull();                      // never a date
    expect(parseDayInput("19/10", now)).toBe("2026-10-19");                     // a filter keeps this year
  });

  it("reads a time on the 24-hour clock", () => {
    expect(parseTimeInput("18:00")).toBe("18:00");
    expect(parseTimeInput("1800")).toBe("18:00");
    expect(parseTimeInput("18h")).toBe("18:00");
    expect(parseTimeInput("9.30")).toBe("09:30");
    expect(parseTimeInput("18")).toBe("18:00");
    expect(parseTimeInput("18.00")).toBe("18:00");
    expect(parseTimeInput("24:00")).toBeNull();
    expect(parseTimeInput("6pm")).toBeNull();
  });
});
