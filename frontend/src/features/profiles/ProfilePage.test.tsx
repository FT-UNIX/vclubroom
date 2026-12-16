import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ProfilePage } from "./ProfilePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderAt(login: string, answer: object | Error) {
  if (answer instanceof Error) vi.mocked(api.GET).mockRejectedValue(answer);
  else vi.mocked(api.GET).mockResolvedValue({ data: answer } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url={`/u/${login}`} path="/u/:login"><ProfilePage /></TestRouter></QueryClientProvider>);
}

const ada = { id: "u1", login: "ada", displayName: "Ada Lopes", bio: "Chess and climbing.\nSee https://example.com", joinedAt: "2026-10-01T10:00:00Z", active: true };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProfilePage", () => {
  it("shows who they are, their bio with links, and our shared or their owned clubs", async () => {
    renderAt("ada", { person: ada, clubs: [
      { id: "c1", slug: "chess", name: "Chess", owner: true, shared: false },
      { id: "c2", slug: "climb", name: "Climbing", owner: false, shared: true },
    ] });

    expect(await screen.findByRole("heading", { name: "Ada Lopes", level: 1 })).toBeTruthy();
    expect(screen.getByText("@ada")).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Ada Lopes (@ada) · Clubroom"));            // R7F-21
    expect(screen.getByText(/· Here since/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "https://example.com" })).toBeTruthy();
    const links = within(screen.getByRole("region", { name: "Clubs" })).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/clubs/chess/about", "/c/climb"]);   // not a member: its public page
    expect(within(links[0]).getByText("Owner")).toBeTruthy();
  });

  it("shows a profile across a block as usual, with no way to connect (PP-2, canConnect)", async () => {
    renderAt("ada", { person: ada, clubs: [], canConnect: false });
    expect(await screen.findByRole("heading", { name: "Ada Lopes", level: 1 })).toBeTruthy();   // never "isn't available"
    expect(screen.queryByRole("button", { name: /^Follow / })).toBeNull();
    expect(screen.queryByRole("button", { name: /friend/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Message/ })).toBeNull();
  });

  it("says little about a disabled account, and nothing about an unknown login", async () => {
    renderAt("ada", { person: { ...ada, bio: null, active: false }, clubs: [] });
    expect(await screen.findByText("This account isn't active.")).toBeTruthy();
    cleanup();
    renderAt("ghost", new ApiError(404, { status: 404, code: "USER_NOT_FOUND" }));
    expect(await screen.findByText("This profile isn't available.")).toBeTruthy();   // PF-1: never "Nobody by that name"
    expect(screen.queryByText(/ghost/)).toBeNull();
    expect(screen.getByRole("link", { name: "← People" }).getAttribute("href")).toBe("/people");
    cleanup();
    renderAt("merged", new ApiError(403, { status: 403, code: "PROFILE_HIDDEN" }));     // PF-1: merged away reads the same
    expect(await screen.findByText("This profile isn't available.")).toBeTruthy();
    expect(screen.queryByText(/merged|blocked|hidden/i)).toBeNull();
    cleanup();
    renderAt("ada", {});                                                                // PF-2: no person in the answer
    expect(await screen.findByText(/Couldn't load this profile/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("blocks someone from the … menu after a confirmation that says what it does (E25-S01)", async () => {
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    renderAt("ada", { person: ada, clubs: [] });

    expect(screen.queryByRole("button", { name: "Block" })).toBeNull();      // in the … menu, not beside Follow (S06 review)
    fireEvent.click(await screen.findByRole("button", { name: "More for Ada Lopes" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Block Ada Lopes" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/You'll stop being friends and stop following each other\./)).toBeTruthy();   // PB-1
    // #1809 (GP2-1): it ends as v1.4.3's did, with their name
    expect(within(dialog).getByText(/collapsed for you\. .*Ada Lopes.* isn't told\. You can unblock them any time\.$/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/blocks/{userId}", { params: { path: { userId: "u1" } } }));
  });

  it("reports the person or, when they show one, their picture from the … menu (E42-S02)", async () => {
    renderAt("ada", { person: { ...ada, avatarUrl: "https://media/ada.png" }, clubs: [] });
    fireEvent.click(await screen.findByRole("button", { name: "More for Ada Lopes" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report picture" }));
    expect(await screen.findByRole("heading", { name: "Report this picture" })).toBeTruthy();
    expect(screen.getByText(/The platform's admins will look at it/)).toBeTruthy();
    cleanup();
    renderAt("ada", { person: ada, clubs: [] });
    fireEvent.click(await screen.findByRole("button", { name: "More for Ada Lopes" }));
    expect(await screen.findByRole("menuitem", { name: "Report Ada Lopes" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Report picture" })).toBeNull();           // initials: nothing to report
  });

  /** The profile, who I blocked and Ada's pinned post, each from its own endpoint. */
  function renderWith({ blocked = [] as string[], pinned = null as object | null } = {}) {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/me/blocks" ? blocked.map((id) => ({ person: { id } }))
        : path === "/api/users/{userId}/pinned-community-post" ? pinned
          : path.startsWith("/api/users/{userId}") || path.startsWith("/api/me") ? null
            : { person: ada, clubs: [{ id: "c2", slug: "climb", name: "Climbing", owner: false, shared: true }] },
    })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/u/ada" path="/u/:login"><ProfilePage /></TestRouter></QueryClientProvider>);
  }

  it("shows someone I blocked only by name, picture and login, with Unblock (PR-a, PS-B, #1713)", async () => {
    renderWith({ blocked: ["u1"], pinned: { id: "p1", body: "My best game", replyCount: 2, topic: { name: "Chess" } } });
    expect(await screen.findByText("You blocked Ada Lopes.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unblock" })).toBeTruthy();
    expect(screen.getByText("@ada")).toBeTruthy();
    expect(screen.queryByText(/Chess and climbing/)).toBeNull();
    expect(screen.queryByText(/Here since/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Clubs" })).toBeNull();
    expect(screen.queryByText("My best game")).toBeNull();
  });

  it("puts focus on Unblock after a block, and back on the profile's actions after Unblock (GP2-4, #1810)", async () => {
    const blocked: string[] = [];
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderWith({ blocked });
    fireEvent.click(await screen.findByRole("button", { name: "More for Ada Lopes" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Block Ada Lopes" }));
    const dialog = await screen.findByRole("dialog");
    blocked.push("u1");                                                           // the server's next answer
    fireEvent.click(within(dialog).getByRole("button", { name: "Block" }));
    const unblock = await screen.findByRole("button", { name: "Unblock" });
    await waitFor(() => expect(document.activeElement).toBe(unblock));
    blocked.length = 0;
    fireEvent.click(unblock);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Unblock" })).toBeNull());
    await waitFor(() => expect(document.activeElement?.closest("header")).toBeTruthy());   // the actions that came back
  });

  it("counts a pinned post's replies in words, and a pictures-only post isn't an empty card (PR-b, PR-c)", async () => {
    renderWith({ pinned: { id: "p1", body: "", media: [], replyCount: 1, topic: { name: "Chess" } } });
    expect(await screen.findByText("A post with pictures")).toBeTruthy();
    expect(screen.getByText("Chess · 1 reply")).toBeTruthy();
    cleanup();
    renderWith({ pinned: { id: "p1", body: "Hi", replyCount: 0, topic: { name: "Chess" } } });
    expect(await screen.findByText("Chess · No replies")).toBeTruthy();
  });
});
