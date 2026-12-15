import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { PublicClubProfilePage } from "./PublicClubProfilePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), DELETE: vi.fn() } }));

const chess = {
  clubId: "c1", slug: "chess-club", name: "Chess Club", tagline: "Blitz on Fridays", description: "**Welcome**", category: "Games",
  tags: ["chess"], status: "ACTIVE", joinPolicy: "OPEN", memberCount: 3, currentEra: 1, foundedAt: "2026-10-18T10:00:00Z",
};

/** Who I am (null = visitor), the public profile, my membership. */
function backend(me: object | null, club: object | ApiError = chess, membership: object = { member: false }) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return me ? Promise.resolve({ data: me }) : Promise.reject(new ApiError(401, null));
    if (path === "/api/public/clubs/{slug}") return club instanceof ApiError ? Promise.reject(club) : Promise.resolve({ data: club });
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: membership });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

function renderProfile(url = "/clubs/chess-club/about") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/clubs/:slug/about"><PublicClubProfilePage /></TestRouter>
    </QueryClientProvider>,
  );
}

const student = { id: "u1", login: "student", admin: false };
const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PublicClubProfilePage", () => {
  it("shows a visitor the profile and sends Join through the login, back to the club", async () => {
    backend(null);
    renderProfile();

    expect(await screen.findByRole("heading", { level: 1, name: "Chess Club" })).toBeTruthy();
    expect((await screen.findByText("Welcome")).tagName).toBe("STRONG");
    expect(screen.getByText("3 members")).toBeTruthy();
    expect(href("#chess")).toBe("/clubs?tag=chess");
    expect((await screen.findByRole("link", { name: "Log in to join" })).getAttribute("href"))
      .toBe("/login?returnTo=%2Fc%2Fchess-club%3Fintent%3Djoin");
  });

  it("lets a logged-in student join straight away", async () => {
    backend(student);
    renderProfile();

    expect((await screen.findByRole("link", { name: "Join club" })).getAttribute("href")).toBe("/c/chess-club?intent=join");
    expect(href("Open club page")).toBe("/c/chess-club");
  });

  it("sends a member to the club page", async () => {
    backend(student, chess, { member: true });
    renderProfile();

    expect(await screen.findByRole("link", { name: "Open club page" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Join club" })).toBeNull();
  });

  it("marks an archived club and links to its history instead of joining", async () => {
    backend(null, { ...chess, status: "ARCHIVED" });
    renderProfile();

    expect(await screen.findByText("Archived")).toBeTruthy();
    expect(href("See its history")).toBe("/c/chess-club/history");
    expect(screen.queryByRole("link", { name: "Join club" })).toBeNull();
  });

  it("says when there is no such club", async () => {
    backend(null, new ApiError(404, { status: 404, code: "CLUB_NOT_FOUND" }));
    renderProfile();

    expect(await screen.findByText("This page isn't available.")).toBeTruthy();   // NX-3, UXW-69: the same for any club not public
    expect(screen.getByText("There's no club at this address.")).toBeTruthy();
    expect(href("Back home")).toBe("/");
    expect(href("Browse clubs")).toBe("/clubs");
  });

  it("offers Cancel request next to a request that waits, not a dead end (#1541)", async () => {
    backend(student, { ...chess, joinPolicy: "APPROVAL" }, { member: false, pendingRequest: true });
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderProfile();
    expect(await screen.findByText("Request sent.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel request" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/join-requests/mine", { params: { path: { clubId: "c1" } } }));
  });

  it("stands in for a member's link opened logged out, with Log in with 42 (UXW-68, #1541)", async () => {
    backend(null);
    renderProfile("/clubs/chess-club/about?returnTo=%2Fc%2Fchess-club%2Fevents");
    // P1541-2: the name goes through isolate(), which leaves a left-to-right name as it is
    expect(await screen.findByText("Log in to see Chess Club's events and channels.")).toBeTruthy();
    // P1541-1: right under the header, after the h1, so it's read next
    const heading = screen.getByRole("heading", { name: "Chess Club" });
    expect(heading.compareDocumentPosition(screen.getByText(/Log in to see/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log in with 42" })).toBeTruthy();
  });

  it("says nothing of the sort to a member, or for a return address that isn't a club page", async () => {
    backend(student);
    renderProfile("/clubs/chess-club/about?returnTo=%2Fc%2Fchess-club%2Fevents");
    expect(await screen.findByRole("heading", { name: "Chess Club" })).toBeTruthy();
    expect(screen.queryByText(/Log in to see/)).toBeNull();
    cleanup();
    backend(null);
    renderProfile("/clubs/chess-club/about?returnTo=%2Fsettings");
    expect(await screen.findByRole("heading", { name: "Chess Club" })).toBeTruthy();
    expect(screen.queryByText(/Log in to see/)).toBeNull();
    for (const elsewhere of ["/c/robot-lab/events", "/c/chess-club/../../settings/security"]) {      // P1541-3
      cleanup();
      renderProfile(`/clubs/chess-club/about?returnTo=${encodeURIComponent(elsewhere)}`);
      expect(await screen.findByRole("heading", { name: "Chess Club" })).toBeTruthy();
      expect(screen.queryByText(/Log in to see/), elsewhere).toBeNull();
    }
  });
});
