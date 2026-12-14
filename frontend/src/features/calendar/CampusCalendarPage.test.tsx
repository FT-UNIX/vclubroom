import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { CampusCalendarPage } from "./CampusCalendarPage";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@fullcalendar/react", () => import("./fullCalendarStub"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T10:00:00Z"));
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const blitz = { id: "e1", title: "Blitz night", clubId: "chess", clubName: "Chess Club", start: "2026-11-03T18:00:00Z", status: "SCHEDULED" };

describe("CampusCalendarPage", () => {
  it("says what comes after an empty month, and goes there (QS-4, #1181)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/calendar/next" ? [{ ...blitz, id: "e9", title: "Robot night", start: "2027-01-12T18:00:00Z" }] : [],
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);

    const line = await screen.findByRole("status");
    expect(line.textContent).toContain("No events in November. Next: Robot night, Tue 12 Jan 2027.");
    fireEvent.click(screen.getByRole("button", { name: "Go to January" }));
    expect(await screen.findByRole("heading", { name: "January 2027" })).toBeTruthy();
  });

  it("shows every readable event with its club, or only my clubs'", async () => {
    vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query: { scope: string } } }) => Promise.resolve({
      data: init.params.query.scope === "mine"
        ? [blitz]
        : [blitz, { id: "e2", title: "Go night", clubId: "go", clubName: "Go Club", start: "2026-11-04T19:00:00Z", status: "SCHEDULED" }],
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);

    // The List names each event's club on its second line (PT-15)
    expect((await screen.findByRole("link", { name: /Go night/ })).textContent).toContain("Go Club");
    fireEvent.click(screen.getByRole("tab", { name: "My clubs" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: /Go night/ })).toBeNull());
    expect(screen.getByRole("link", { name: /Blitz night/ }).textContent).toContain("Chess Club");
  });
});
