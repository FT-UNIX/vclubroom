import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { HomePage } from "./HomePage";

const memberships = vi.hoisted(() => ({ data: [] as unknown[] }));
const requests = vi.hoisted(() => ({ data: [] as unknown[] }));
const asked = vi.hoisted(() => ({ data: [] as unknown[] as unknown[] | undefined, isError: false }));

vi.mock("./api", () => ({ useMyClubs: () => ({ data: memberships.data, isPending: false, isError: false }) }));
vi.mock("@/features/clubs", () => ({ useMyClubRequests: () => ({ data: requests.data }) }));
vi.mock("@/features/membership", () => ({
  useMyJoinRequests: () => ({ data: asked.data, isPending: false, isError: asked.isError, isRefetching: false, refetch: vi.fn() }),
}));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { login: "ana" } }) }));
vi.mock("@/features/calendar", () => ({
  useCampusCalendar: () => ({ data: [], isPending: false, isError: false }),
  useNextEvents: () => ({ data: [], isPending: false, isError: false, isSuccess: true }),
}));
vi.mock("@/features/chat", () => ({ useChatUnread: () => ({ data: [] }) }));
vi.mock("@/features/forum", () => ({ useForumUnread: () => ({ data: [] }) }));
vi.mock("@/features/feed", () => ({ ForYou: () => null }));
vi.mock("@/features/goals", () => ({ TodayStrip: () => null }));

afterEach(() => { cleanup(); asked.data = []; asked.isError = false; });

const home = () => render(<TestRouter><HomePage /></TestRouter>);

describe("HomePage › My clubs", () => {
  it("shows a club waiting for review, linked to its page (R3E-1)", () => {
    memberships.data = [];
    requests.data = [
      { id: "c1", name: "Robot Lab", slug: "robot-lab", status: "PENDING_APPROVAL" },
      { id: "c2", name: "Old Idea", slug: "old-idea", status: "REJECTED" },
    ];
    home();
    expect(screen.getByRole("link", { name: "Robot Lab, waiting for review" }).getAttribute("href")).toBe("/c/robot-lab");
    expect(screen.queryByText("Old Idea")).toBeNull();                 // a rejected request isn't a club of mine
    expect(screen.queryByText("No clubs yet")).toBeNull();
  });

  it("offers to find a club when there is nothing at all", () => {
    memberships.data = [];
    requests.data = [];
    home();
    expect(screen.getByText("No clubs yet")).toBeTruthy();
  });

  it("shows clubs I asked to join after mine, linked to their page (FR-B2, #1369)", () => {
    memberships.data = [];
    requests.data = [];
    asked.data = [{ requestId: "r1", clubId: "c3", name: "Chess Club", slug: "chess", requestedAt: "2026-12-13T10:00:00Z" }];
    home();
    expect(screen.getByRole("link", { name: "Chess Club, asked to join" }).getAttribute("href")).toBe("/c/chess");
    expect(screen.getByText("Asked to join")).toBeTruthy();
    expect(screen.queryByText("No clubs yet")).toBeNull();
  });

  it("says the clubs couldn't load when the requests fail, never no clubs (FR-B2, PT-18)", () => {
    memberships.data = [];
    requests.data = [];
    asked.data = undefined;
    asked.isError = true;
    home();
    expect(screen.getByText(/Couldn't load your clubs/)).toBeTruthy();
    expect(screen.queryByText("No clubs yet")).toBeNull();
  });
});
