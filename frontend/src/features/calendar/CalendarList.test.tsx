import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { CalendarItem } from "./api";
import { CalendarList } from "./CalendarList";

afterEach(cleanup);

const now = new Date("2026-12-10T10:00:00Z");      // Thu 10 Dec, Lisbon is UTC in winter
const event = (id: string, start: string, end: string, extra: Partial<CalendarItem> = {}): CalendarItem =>
  ({ id, title: id, start, end, clubId: "c1", clubName: "Robotics", status: "SCHEDULED", ...extra });

function show(items: CalendarItem[], month = "2026-12", showClub = true) {
  render(<TestRouter><CalendarList items={items} deadlines={[]} month={month} showClub={showClub} now={now} /></TestRouter>);
}

describe("CalendarList (PT-15)", () => {
  it("starts the current month at today, with the earlier days a click away", () => {
    show([event("Past", "2026-12-03T18:00:00Z", "2026-12-03T20:00:00Z"), event("Tonight", "2026-12-10T19:00:00Z", "2026-12-10T21:00:00Z", { myRsvp: "GOING" })]);
    expect(screen.getByRole("heading", { level: 3, name: "Today · Thu 10 Dec" })).toBeTruthy();
    const tonight = screen.getByRole("link", { name: /Tonight/ });
    expect(tonight.textContent).toContain("19:00–21:00");
    expect(tonight.textContent).toContain("Robotics");
    expect(tonight.textContent).toContain("Going");
    expect(screen.queryByRole("link", { name: /Past/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show earlier this month (1)" }));
    expect(screen.getByRole("link", { name: /Past/ })).toBeTruthy();
  });

  it("says when only past events are left, and when the period has none", () => {
    show([event("Past", "2026-12-03T18:00:00Z", "2026-12-03T20:00:00Z")]);
    expect(screen.getByText("No more events this month.")).toBeTruthy();
    cleanup();
    show([], "2027-01");
    expect(screen.getByText(/^No events in January( 2027)?\.$/)).toBeTruthy();                  // EV-3 (#1432): the month by name
    expect(screen.queryByRole("button", { name: /Show earlier/ })).toBeNull();
  });

  it("lists a multi-day event on each of its days, and leaves the club off a club's own Events", () => {
    show([event("Camp", "2027-01-08T19:00:00Z", "2027-01-10T01:00:00Z", { status: "CANCELLED" })], "2027-01", false);
    const rows = screen.getAllByRole("link", { name: /Camp/ });
    expect(rows.map((row) => row.querySelector(".font-mono")?.textContent)).toEqual(["from 19:00", "All day", "until 01:00"]);
    expect(rows[0]!.textContent).not.toContain("Robotics");
    expect(rows.map((row) => row.textContent?.match(/Day \d of \d/)?.[0])).toEqual(["Day 1 of 3", "Day 2 of 3", "Day 3 of 3"]);
    expect(rows[0]!.textContent).toContain("Cancelled");
  });
});
