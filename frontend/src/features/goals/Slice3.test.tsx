import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { TemplatePicker } from "./TemplatePicker";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
}

describe("Goals slice 3 (E36-S03)", () => {
  it("the leaderboard shows the top and me, and I can hide myself", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: {
      top: [{ rank: 1, person: { id: "a", displayName: "Ana" }, currentStreak: 9, longestStreak: 12 }],
      me: { rank: 4, person: { id: "m", displayName: "Me" }, currentStreak: 2, longestStreak: 5, me: true }, hidden: false,
    } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { top: [], hidden: true, me: { person: { id: "m" }, currentStreak: 2, me: true } } } as never);
    wrap(<LeaderboardPanel goal={{ id: "g1", leaderboard: true, joined: true, challenge: {} }} />);
    const list = await screen.findByRole("list", { name: "Top streaks" });
    expect(within(list).getByText("Ana")).toBeTruthy();
    expect(within(list).getByText("You")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide me from the leaderboard" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goals/{goalId}/leaderboard/hidden", { params: { path: { goalId: "g1" } } }));
    expect(await screen.findByText(/You're hidden/)).toBeTruthy();
  });

  it("counts the people who haven't checked in yet, without naming them (CG-7, #1750)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { top: [{ rank: 1, person: { id: "a", displayName: "Ana" }, currentStreak: 3 }], notCheckedIn: 8 } } as never);
    wrap(<LeaderboardPanel goal={{ id: "g1", leaderboard: true, challenge: {} }} />);
    expect(await screen.findByText("8 people haven't checked in yet.")).toBeTruthy();
  });

  it("shows nothing when the leaderboard is off", () => {
    wrap(<LeaderboardPanel goal={{ id: "g1", leaderboard: false, challenge: {} }} />);
    expect(api.GET).not.toHaveBeenCalled();
    expect(screen.queryByText("Leaderboard")).toBeNull();
  });

  it("a template fills the form instead of creating anything", () => {
    const onFill = vi.fn();
    wrap(<TemplatePicker onFill={onFill} />);
    fireEvent.click(screen.getByRole("button", { name: /30-day challenge/ }));
    expect(onFill).toHaveBeenCalledWith(expect.objectContaining({ kind: "CHALLENGE", cadence: "DAILY" }));
    fireEvent.click(screen.getByRole("button", { name: /Reading plan/ }));
    const spread = screen.getByRole("button", { name: "Spread the chapters" });
    fireEvent.click(spread);                                                          // #1702: says what's missing
    expect(screen.getByText(/Book: fill this in\./)).toBeTruthy();
    expect(onFill).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Book"), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText("Chapters"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Finish by"), { target: { value: "2099-01-31" } });
    fireEvent.click(spread);
    expect(onFill).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Read Dune", kind: "MILESTONES" }));
    expect(api.PUT).not.toHaveBeenCalled();
  });
});
