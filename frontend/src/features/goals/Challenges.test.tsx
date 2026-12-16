import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { FeaturedGoalStrip, readOnlyLine } from "./FeaturedGoalStrip";
import { StreakRow } from "./StreakRow";
import { TodayStrip } from "./TodayStrip";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Challenges (E36-S02)", () => {
  it("says a weekly challenge's streak in weeks (EG-2, #1829)", () => {
    render(<StreakRow cadence="WEEKLY" challenge={{ currentStreak: 2, longestStreak: 4, recent: [] }} />);
    expect(screen.getByText("2-week streak, longest 4")).toBeTruthy();
    cleanup();
  });

  it("shows footprints with a text equivalent, including naps", () => {
    render(<StreakRow challenge={{ currentStreak: 3, longestStreak: 7, recent: [
      { period: "2026-12-17", mark: "DONE" }, { period: "2026-12-18", mark: "NAPPED" }, { period: "2026-12-19", mark: "DONE" }, { period: "2026-12-20", mark: "OPEN" },
    ] }} />);
    expect(screen.getByRole("list", { name: /2026-12-18 napped/ })).toBeTruthy();
    expect(screen.getByText("3-day streak, longest 7")).toBeTruthy();          // EG-2 (#1829): never "period"
    expect(screen.getByText("z")).toBeTruthy();
  });

  it("the Today strip lists up to 3, checks in with one tap, and hides when empty", async () => {
    const entries = [
      { goalId: "c1", goalTitle: "Daily kata", clubSlug: "chess", clubName: "Chess", kind: "CHALLENGE", checkedIn: false, currentStreak: 4 },
      { goalId: "g1", goalTitle: "Dune", clubSlug: "books", clubName: "Books", kind: "MILESTONES", itemId: "i1", itemTitle: "Chapters 1-5", dueOn: "2026-12-21" },
      { goalId: "g2", goalTitle: "Jam", clubSlug: "games", clubName: "Games", kind: "CHECKLIST", itemId: "i2", itemTitle: "Prototype", dueOn: "2026-12-22" },
      { goalId: "g3", goalTitle: "Run", clubSlug: "run", clubName: "Run", kind: "CHECKLIST", itemId: "i3", itemTitle: "5k", dueOn: "2026-12-23" },
    ];
    vi.mocked(api.GET).mockResolvedValue({ data: entries } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    wrap(<TodayStrip />);
    const today = await screen.findByRole("region", { name: /Today/ });
    expect(within(today).getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(within(today).getByRole("button", { name: "Check in to Daily kata" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goals/{goalId}/checkin", { params: { path: { goalId: "c1" } } }));
    fireEvent.click(within(today).getByRole("button", { name: "See all (4)" }));
    expect(within(today).getAllByRole("listitem")).toHaveLength(4);
  });

  it("a featured challenge shows its streak and check-in, not checklist counts", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
      { id: "c1", title: "A puzzle a day", featured: true, kind: "CHALLENGE", progress: "PERSONAL", itemCount: 0, myDone: 0, joiners: 3,
        challenge: { currentStreak: 12, checkedInCount: 3, checkedIn: false, recent: [] } },
    ] } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    wrap(<FeaturedGoalStrip clubId="club" slug="chess" />);
    const strip = await screen.findByRole("region", { name: "Featured goal" });
    expect(within(strip).getByText(/3 of 3 checked in/)).toBeTruthy();
    expect(within(strip).queryByText(/0 of 0/)).toBeNull();
    fireEvent.click(within(strip).getByRole("button", { name: "Check in to A puzzle a day" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goals/{goalId}/checkin", { params: { path: { goalId: "c1" } } }));
  });

  it("in an archived club the featured goal is read-only: no check-in, and it says why (GA-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
      { id: "c1", title: "A puzzle a day", featured: true, kind: "CHALLENGE", progress: "PERSONAL", itemCount: 0, myDone: 0, joiners: 3,
        challenge: { currentStreak: 12, checkedInCount: 3, checkedIn: false, recent: [] } },
    ] } as never);
    wrap(<FeaturedGoalStrip clubId="club" slug="chess" readOnly={readOnlyLine("Chess Club", "ARCHIVED")} />);
    const strip = await screen.findByRole("region", { name: "Featured goal" });
    expect(within(strip).getByText("Chess Club is archived, so this goal is read-only.")).toBeTruthy();
    expect(within(strip).queryByRole("button")).toBeNull();
    expect(readOnlyLine("Chess Club", "SUSPENDED")).toBe("Chess Club is suspended, so this goal is paused.");   // FGA1-1
  });

  it("the Today strip shows nothing when there's nothing", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    wrap(<TodayStrip />);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /Today/ })).toBeNull();
  });
});
