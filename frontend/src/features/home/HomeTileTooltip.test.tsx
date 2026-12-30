import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// 55-1: the tooltip's code is held until the test lets it arrive
const gate = vi.hoisted(() => { let open: () => void = () => {}; const ready = new Promise<void>((done) => { open = done; }); return { ready, open: () => open() }; });
vi.mock("@/shared/ui/tooltip", async (importOriginal) => { await gate.ready; return importOriginal(); });

afterEach(cleanup);

describe("Home's club tiles and their tooltip (#1855 review)", () => {
  it("a tile with keyboard focus keeps it when the tooltip's code arrives, and gets its tooltip once left (55-1)", async () => {
    const name = "The Very Long Named Society of Competitive Programming";
    memberships.data = [{ clubId: "c1", name, slug: "long", status: "ACTIVE" }, { clubId: "c2", name: "Chess", slug: "chess", status: "ACTIVE" }];
    requests.data = [];
    render(<TestRouter><HomePage /><button type="button">Elsewhere</button></TestRouter>);
    const tile = screen.getByRole("link", { name });
    tile.focus();
    await act(async () => { await new Promise((done) => setTimeout(done, 1700)); });   // past its idle wait: the import is asked
    gate.open();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise((done) => setTimeout(done, 50)); });
    // the code is in (the other tiles changed over); the focused tile is the same node, still focused
    expect(document.activeElement).toBe(tile);
    expect(tile.isConnected).toBe(true);
    fireEvent.blur(tile);
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    await waitFor(() => expect(screen.getByRole("link", { name })).not.toBe(tile));   // left: now the tooltip's trigger
  }, 10_000);

  it("Home's one column keeps its rows' own heights while sections load (55-2)", () => {
    memberships.data = [];
    requests.data = [];
    const { container } = render(<TestRouter><HomePage /></TestRouter>);
    expect(container.querySelector(".min-h-dvh")?.className).toContain("content-start");
  });
});
