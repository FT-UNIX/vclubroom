import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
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

const dune: Goal = { id: "g1", title: "Dune", progress: "PERSONAL", joined: true, itemCount: 2, myDone: 2, announceFinish: true, announceMyFinishes: false };

describe("Finishing a goal (#1097, CG-6, F457-1)", () => {
  it("offers Share in chat on my finished row, and says where it went", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    wrap(<FinishedCard goal={dune} clubName="Chess" />);
    expect(screen.getByRole("heading", { name: "You finished Dune!" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Share in chat" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/goals/{goalId}/finish/share", { params: { path: { goalId: "g1" } } }));
    expect(await screen.findByText("Shared in Chess's chat.", { selector: "p" })).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Shared in Chess's chat.");
  });

  it("says when the club stopped sharing finishes (GOAL_ANNOUNCE_OFF)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(422, { status: 422, code: "GOAL_ANNOUNCE_OFF", detail: "This goal's finishes aren't shared in the club's chat." }));
    wrap(<FinishedCard goal={dune} clubName="Chess" />);
    fireEvent.click(screen.getByRole("button", { name: "Share in chat" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Chess doesn't share finishes in chat any more.", expect.anything()));
  });

  it("offers nothing when my finishes are announced already, or sharing isn't allowed", () => {
    wrap(<FinishedCard goal={{ ...dune, announceMyFinishes: true }} />);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    wrap(<FinishedCard goal={{ ...dune, announceFinish: false }} />);
    expect(screen.getByRole("heading", { name: "You finished Dune!" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Leaderboard (#1097, CG-7)", () => {
  it("shares ranks between equal streaks and leaves 0 unranked", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: {
      top: [
        { person: { id: "a", displayName: "Ana" }, rank: 1, currentStreak: 9 },
        { person: { id: "b", displayName: "Bea" }, rank: 2, currentStreak: 5 },
        { person: { id: "c", displayName: "Cy" }, rank: 2, currentStreak: 5 },
        { person: { id: "d", displayName: "Dan" }, rank: 4, currentStreak: 2 },
      ],
      me: { person: { id: "m" }, me: true, rank: null, currentStreak: 0 },
    } } as never);
    wrap(<LeaderboardPanel goal={{ id: "c1", title: "Kata", challenge: {}, leaderboard: true, joined: true }} />);
    const board = await screen.findByRole("list", { name: "Top streaks" });
    const ranks = within(board).getAllByRole("listitem").map((row) => row.firstElementChild?.textContent);
    expect(ranks).toEqual(["1", "2= (tied)", "2= (tied)", "4", "–"]);
  });
});
