import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { HomePage } from "./HomePage";

const memberships = vi.hoisted(() => ({ data: [] as unknown[] }));
const requests = vi.hoisted(() => ({ data: [] as unknown[] }));

vi.mock("./api", () => ({ useMyClubs: () => ({ data: memberships.data, isPending: false, isError: false }) }));
vi.mock("@/features/clubs", () => ({ useMyClubRequests: () => ({ data: requests.data }) }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { login: "ana" } }) }));
vi.mock("@/features/calendar", () => ({
  useCampusCalendar: () => ({ data: [], isPending: false, isError: false }),
  useNextEvents: () => ({ data: [], isPending: false, isError: false, isSuccess: true }),
  placeOf: (event: { location?: string; online?: boolean }) => event.location || (event.online ? "Online" : undefined),
  homeRange: () => ({ from: "2026-12-15T12:00:00.000Z", to: "2026-12-29T18:00:00.000Z" }),
}));
vi.mock("@/features/chat", () => ({ useChatUnread: () => ({ data: [] }) }));
vi.mock("@/features/forum", () => ({ useForumUnread: () => ({ data: [] }) }));
vi.mock("@/features/feed", () => ({ ForYou: () => null }));
vi.mock("@/features/goals", () => ({ TodayStrip: () => null }));
vi.mock("./HomeCards", () => ({ HomeCards: () => null }));                     // invitations and Busy: HomeCards.test

afterEach(cleanup);

const home = () => render(<TestRouter><HomePage /></TestRouter>);

describe("HomePage › My clubs", () => {
  it("shows a club waiting for review, linked to its page (R3E-1)", () => {
    memberships.data = [];
    requests.data = [
      { id: "c1", name: "Robot Lab", slug: "robot-lab", status: "PENDING_APPROVAL" },
      { id: "c2", name: "Old Idea", slug: "old-idea", status: "REJECTED" },
    ];
    home();
    const tile = screen.getByRole("link", { name: "Robot Lab, waiting for review" });
    expect(tile.getAttribute("href")).toBe("/c/robot-lab");
    // 16-1 (#1814): the initials are drawn, not text, so the tile's name is all it says (WCAG 2.5.3)
    expect(tile.textContent).not.toContain("RL");
    expect(screen.queryByText("Old Idea")).toBeNull();                 // a rejected request isn't a club of mine
    expect(screen.queryByText("No clubs yet")).toBeNull();
  });

  it("a long club name keeps two lines under its picture, the whole name in the link (LY-9 vs PT-8, #1855)", () => {
    const name = "The Very Long Named Society of Competitive Programming and Algorithms";
    memberships.data = [{ clubId: "c9", name, slug: "long", status: "ACTIVE" }];
    requests.data = [];
    home();
    const tile = screen.getByRole("link", { name });
    expect(tile.getAttribute("href")).toBe("/c/long");
    const shown = tile.querySelector("[data-clamp-tooltip]");             // the layout gate lets this clamp be
    expect(shown?.textContent).toBe(name);
    expect(shown?.className).toContain("line-clamp-2");
  });

  it("Next up with nothing soon keeps its link's row, so the link arriving moves nothing (55-5, #1896)", () => {
    memberships.data = [];
    requests.data = [];
    home();
    const line = screen.getByText("Nothing in the next two weeks.", { exact: false });
    const row = line.parentElement?.querySelector(".min-h-5");
    expect(row?.className).toContain("pointer-coarse:min-h-11");                 // the link's 44 px on touch, held
    expect(row?.querySelector("a")).toBeTruthy();                                // here the answers are in: Browse clubs
  });

  it("offers to find a club when there is nothing at all", () => {
    memberships.data = [];
    requests.data = [];
    home();
    expect(screen.getByText("No clubs yet")).toBeTruthy();
    // #1817 (WCAG 1.4.1): a link in running text is told apart by more than colour
    const start = screen.queryByRole("link", { name: "start a club" });
    if (start) expect(start.className.split(" ")).toContain("underline");
  });
});
