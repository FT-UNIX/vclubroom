// CA-1 (#1424): the device is somewhere else than Lisbon. Set before any date is made; Node reads TZ when it changes.
process.env.TZ = "UTC";

import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CalendarView } from "./CalendarView";

const before = process.env.TZ;
afterEach(cleanup);
afterAll(() => { process.env.TZ = before; });

// 00:30 in Lisbon on 15 July (summer, UTC+1) is still 14 July in UTC
const late = { id: "e1", title: "Night owls", start: "2026-07-14T23:30:00Z", end: "2026-07-15T00:30:00Z", status: "SCHEDULED" } as const;

function grid(view: "month" | "week") {
  render(<TestRouter url="/calendar" path="/calendar">
    <CalendarView view={view} date="2026-07-15" showClub={false} onRangeChange={vi.fn()} items={[late]} />
  </TestRouter>);
}

describe("the grids are in Lisbon time, whatever the device's zone (CA-1)", () => {
  it("Month puts a 00:30 Lisbon event on Lisbon's day", async () => {
    expect(new Date(late.start).getDate()).toBe(14);                        // the device really is on UTC
    grid("month");
    const event = await screen.findByText(/Night owls/);
    expect(event.closest("[data-date]")?.getAttribute("data-date")).toBe("2026-07-15");
  });

  it("Week puts it in Lisbon's column, at 00:30", async () => {
    grid("week");
    const event = await screen.findByText(/Night owls/);
    expect(event.closest("[data-date]")?.getAttribute("data-date")).toBe("2026-07-15");
    const time = document.querySelector(".week-time");
    expect(time?.textContent).toBe("00:30–01:30");
    expect(time?.querySelector(".week-end")?.textContent).toBe("–01:30");          // GP2-5a: what a narrow column hides
  });
});
