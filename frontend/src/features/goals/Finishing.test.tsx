import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import type { Goal } from "./api";
import { FinishedCard } from "./FinishedCard";
import { LeaderboardPanel } from "./LeaderboardPanel";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const dune: Goal = { id: "g1", title: "Dune", progress: "PERSONAL", joined: true, itemCount: 2, myDone: 2, announceFinish: true, myAnnounceFinish: null };

describe("Finishing a goal (#1097, CG-6)", () => {
  it("offers Share and asks once whether to announce finishes from now on", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { ...dune, myAnnounceFinish: false } } as never);
    wrap(<FinishedCard goal={dune} />);

    expect(screen.getByRole("heading", { name: "You finished Dune!" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share to club chat" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/goals/{goalId}/finish/share", { params: { path: { goalId: "g1" } } }));
    expect(await screen.findByRole("button", { name: "Shared in the club's chat" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goals/{goalId}/me/announce", { params: { path: { goalId: "g1" } }, body: { on: false } }));
  });

  it("once answered, it's a switch; with sharing not allowed, nothing is offered", () => {
    wrap(<FinishedCard goal={{ ...dune, myAnnounceFinish: true }} />);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("button", { name: "Share to club chat" })).toBeNull();     // announced already
    cleanup();

    wrap(<FinishedCard goal={{ ...dune, announceFinish: false }} />);
    expect(screen.getByRole("heading", { name: "You finished Dune!" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("Leaderboard (#1097, CG-7)", () => {
  it("shares ranks between equal streaks, leaves 0 unranked and counts who hasn't started", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: {
      top: [
        { person: { id: "a", displayName: "Ana" }, rank: 1, currentStreak: 9 },
        { person: { id: "b", displayName: "Bea" }, rank: 2, currentStreak: 5 },
        { person: { id: "c", displayName: "Cy" }, rank: 2, currentStreak: 5 },
        { person: { id: "d", displayName: "Dan" }, rank: 4, currentStreak: 2 },
      ],
      me: { person: { id: "m" }, me: true, rank: null, currentStreak: 0 },
      notStartedCount: 8,
    } } as never);
    wrap(<LeaderboardPanel goal={{ id: "c1", title: "Kata", challenge: {}, leaderboard: true, joined: true }} />);

    const board = await screen.findByRole("list", { name: "Top streaks" });
    const ranks = within(board).getAllByRole("listitem").map((row) => row.firstElementChild?.textContent);
    expect(ranks).toEqual(["1", "2= (tied)", "2= (tied)", "4", "–"]);
    expect(screen.getByText("8 people haven't checked in yet.")).toBeTruthy();
  });
});
