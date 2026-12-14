import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ClubEventsPage } from "./ClubEventsPage";

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@fullcalendar/react", () => import("./fullCalendarStub"));

const items = [
  { id: "e1", title: "Blitz night", start: "2026-11-03T18:00:00Z", end: "2026-11-03T21:00:00Z", clubName: "Chess Club", status: "SCHEDULED" },
  { id: "e2", title: "Simul", start: "2026-11-05T18:00:00Z", end: "2026-11-05T20:00:00Z", clubName: "Chess Club", status: "CANCELLED" },
];

function renderPage(status: string, permissions: string[]) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/clubs/{clubId}/membership/me" ? { member: true, owner: false, roles: [], permissions }
      : path === "/api/clubs/{clubId}/events" ? items : [],
  })) as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/c/chess/events" path="/c/chess/events" routes={{ "/events/:eventId": <p>event page</p> }} outletContext={{ id: "c1", status }} onReady={(handle) => { router = handle; }}><ClubEventsPage /></TestRouter></QueryClientProvider>);
  return router;
}

// PT-15's List opens on the current month, from today: 1 November 2026 here
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();                                              // a stubbed matchMedia goes back to the phone
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("ClubEventsPage", () => {
  it("opens on the List of this month: the events by day, cancelled ones struck through and marked (PT-15)", async () => {
    const router = renderPage("ACTIVE", []);

    const blitz = await screen.findByRole("link", { name: /Blitz night/ });
    expect(blitz.textContent).toContain("18:00–21:00");
    expect(blitz.textContent).not.toContain("Chess Club");          // a club's own Events leaves its name off
    expect(screen.getByRole("heading", { level: 3, name: "Tue 3 Nov" })).toBeTruthy();
    const simul = screen.getByRole("link", { name: /Simul/ });
    expect(simul.textContent).toContain("Cancelled");
    expect(simul.querySelector(".line-through")?.textContent).toBe("Simul");
    expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/events", {
      params: { path: { clubId: "c1" }, query: { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" } },
    });
    fireEvent.click(blitz);
    await waitFor(() => expect(router.location().pathname).toBe("/events/e1"));
  });

  it("shows phones the List only, with no switch, and keeps a remembered Month for wider screens (#1568)", async () => {
    localStorage.setItem("calendar.view", "month");                                       // chosen on a laptop
    renderPage("ACTIVE", []);                                                              // test-setup: a phone
    expect(await screen.findByRole("link", { name: /Blitz night/ })).toBeTruthy();        // the List
    expect(screen.queryByRole("button", { name: "Month" })).toBeNull();
    expect(screen.queryByRole("group", { name: "View" })).toBeNull();
    expect(localStorage.getItem("calendar.view")).toBe("month");
    localStorage.removeItem("calendar.view");
  });

  it("loads the Month grid when picked, and remembers it", async () => {
    // from 640 px the switch is there (a phone gets the List only, #1568)
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("min-width: 40rem"), media: query, onchange: null,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
    }) as MediaQueryList);
    renderPage("ACTIVE", []);
    await screen.findByRole("link", { name: /Blitz night/ });
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    // The grid's code loads now (LazyCalendarView): give a cold test worker more than the default second
    expect(await screen.findByRole("button", { name: "Blitz night" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Simul" }).className).toContain("event-cancelled");
    expect(localStorage.getItem("calendar.view")).toBe("month");
    // The grid asks for the range it shows (from the Monday before the 1st); the List's month stays up meanwhile
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/events", {
      params: { path: { clubId: "c1" }, query: { from: "2026-10-26T00:00:00+00:00", to: "2026-12-07T00:00:00+00:00" } },
    }));
  });

  it("offers New event to event managers of an active club only", async () => {
    renderPage("ACTIVE", ["EVENT_MANAGE"]);
    expect(await screen.findByRole("button", { name: "New event" }, { timeout: 3000 })).toBeTruthy();
    cleanup();
    renderPage("ACTIVE", []);
    expect(await screen.findByRole("link", { name: /Blitz night/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New event" })).toBeNull();
    cleanup();
    renderPage("ARCHIVED", ["EVENT_MANAGE"]);
    expect(await screen.findByRole("link", { name: /Blitz night/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New event" })).toBeNull();
  });
});
