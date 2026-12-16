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
      data: path === "/api/calendar/next" ? [{ ...blitz, id: "e9", title: "Robot night", start: "2027-01-12T18:00:00Z" }]
        : path === "/api/me/memberships" ? [{ clubId: "chess", status: "ACTIVE" }] : [],
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);

    // #1536: My clubs names itself, with See everything; Everything says what comes next
    expect((await screen.findByRole("status")).textContent).toContain("No events in your clubs in November.");
    expect(screen.getByRole("button", { name: "See everything" })).toBeTruthy();         // CA-2: My clubs offers the rest
    fireEvent.click(screen.getByRole("tab", { name: "Everything" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("No events in November. Next: Robot night, Tue 12 Jan 2027."));
    fireEvent.click(screen.getByRole("button", { name: "Go to January" }));
    expect(await screen.findByRole("heading", { name: "January 2027" })).toBeTruthy();
  });

  it("opens on my clubs' events (U-61 A), and Everything shows every readable one with its club (CA-2, #1536)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init?: { params?: { query?: { scope?: string } } }) => Promise.resolve({
      data: path === "/api/me/memberships" ? [{ clubId: "chess", status: "ACTIVE" }] : init?.params?.query?.scope === "mine"
        ? [blitz]
        : [blitz, { id: "e2", title: "Go night", clubId: "go", clubName: "Go Club", start: "2026-11-04T19:00:00Z", status: "SCHEDULED" }],
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["My clubs", "Everything"]);
    // The List names each event's club on its second line (PT-15)
    expect((await screen.findByRole("link", { name: /Blitz night/ })).textContent).toContain("Chess Club");
    expect(screen.queryByRole("link", { name: /Go night/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Everything" }));
    expect((await screen.findByRole("link", { name: /Go night/ })).textContent).toContain("Go Club");
  });

  it("with no clubs, My clubs says so, with Browse clubs and See everything (CA-2, #1536)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/memberships" ? [] : [] })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("You're not in any clubs yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Browse clubs" }).getAttribute("href")).toBe("/clubs");
    fireEvent.click(screen.getByRole("button", { name: "See everything" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: "Everything" }).getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "November 2026" })));   // #1536
  });

  it("says only that the events didn't load, never an empty month beside it (#1536)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/calendar" ? Promise.reject(new Error("down"))
      : Promise.resolve({ data: path === "/api/me/memberships" ? [{ clubId: "chess", status: "ACTIVE" }] : [] })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><CampusCalendarPage /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText(/Couldn't load the events/)).toBeTruthy();
    expect(screen.queryByText(/No events/)).toBeNull();
  });
});
