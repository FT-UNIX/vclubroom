import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ProfilePage } from "./ProfilePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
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
    expect(await screen.findByText("Nobody by that name")).toBeTruthy();
  });

  it("blocks someone from the … menu after a confirmation that says what it does (E25-S01)", async () => {
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    renderAt("ada", { person: ada, clubs: [] });

    expect(screen.queryByRole("button", { name: "Block" })).toBeNull();      // in the … menu, not beside Follow (S06 review)
    fireEvent.click(await screen.findByRole("button", { name: "More for Ada Lopes" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Block Ada Lopes" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/They aren't told/)).toBeTruthy();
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
});
