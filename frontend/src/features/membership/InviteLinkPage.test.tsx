import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { InviteLinkPage } from "./InviteLinkPage";
import { wholeText } from "@/shared/ui/wholeText";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const me = { id: "u1", login: "ana", displayName: "Ana" };

/** A backend by path: who I am (null: logged out), the logged-in preview, the public one. */
function renderPage({ member, visitor, loggedIn = true }: { member?: object | Error; visitor?: object; loggedIn?: boolean }) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return loggedIn ? Promise.resolve({ data: me }) : Promise.reject(new ApiError(401, { status: 401, code: "SESSION_ENDED" } as never));
    if (path === "/api/public/invites/{token}") return Promise.resolve({ data: visitor });
    return member instanceof Error ? Promise.reject(member) : Promise.resolve({ data: member });
  }) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { membershipId: "m1", landingPath: "/c/go" } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/invite/tok123" path="/invite/:token" routes={{ "/c/:slug": <p>club home</p> }}><InviteLinkPage /></TestRouter></QueryClientProvider>);
}

const base = { clubId: "c1", clubSlug: "go", clubName: "Go Club", expiresAt: "2026-12-05T10:00:00Z", alreadyMember: false, tagline: "Stones and coffee", memberCount: 48 };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("InviteLinkPage, logged in", () => {
  it("names who invited me while they're a member, joins, and lands in the club", async () => {
    renderPage({ member: { ...base, state: "ACTIVE", inviterName: "Rui" } });
    expect(await screen.findByText("Rui invited you to")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Go Club" })).toBeTruthy();
    expect(screen.getByText("48 members")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join Go Club" }));
    expect(await screen.findByText("club home")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/invite-links/{token}/join", { params: { path: { token: "tok123" } } });
  });

  it("says someone blocked from the club can't join, even through a link (AM-8, #1142)", async () => {
    renderPage({ member: { ...base, state: "ACTIVE", inviterName: "Rui" } });
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(403, { status: 403, code: "CLUB_BLOCKED" }));
    fireEvent.click(await screen.findByRole("button", { name: "Join Go Club" }));
    expect((await screen.findByRole("alert")).textContent).toBe("You can't join Go Club.");
  });

  it("says \"You're invited to\" when the creator left", async () => {
    renderPage({ member: { ...base, state: "ACTIVE", inviterName: null } });
    expect(await screen.findByText("You're invited to")).toBeTruthy();
  });

  it("says nothing about the club behind a dead link (H4)", async () => {
    renderPage({ member: { state: "USED_UP", clubId: null, clubSlug: null, clubName: null } });
    expect(await screen.findByText("This invite link doesn't work any more")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Browse clubs" }).getAttribute("href")).toBe("/clubs");
  });

  it("tells a removed member the link can't bring them back, and points to the club's page (#376)", async () => {
    renderPage({ member: { ...base, state: "REMOVED" } });
    expect(await screen.findByText(/You were removed from this club/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    expect(screen.getByRole("link", { name: "See Go Club" }).getAttribute("href")).toBe("/clubs/go/about");
  });

  it("sends members straight to the club", async () => {
    renderPage({ member: { ...base, state: "ACTIVE", alreadyMember: true } });
    expect(await screen.findByRole("link", { name: "Open Go Club" })).toBeTruthy();
  });

  it("tells a member they're in even when the link is dead (G-1), titled by the club (G-6)", async () => {
    renderPage({ member: { ...base, state: "EXPIRED", alreadyMember: true } });
    expect(await screen.findByText("You're already a member.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Go Club" })).toBeTruthy();
    expect(screen.queryByText("This invite link doesn't work any more")).toBeNull();
    await waitFor(() => expect(document.title).toMatch(/^Join Go Club/));
  });

  it("titles a dead link \"Invite link\" (G-6)", async () => {
    renderPage({ member: { state: "REVOKED", clubName: null } });
    await screen.findByText("This invite link doesn't work any more");
    await waitFor(() => expect(document.title).toMatch(/^Invite link/));
  });

  it("shows the dead-link page when the link dies before Join (G-2)", async () => {
    renderPage({ member: { ...base, state: "ACTIVE" } });
    vi.mocked(api.POST).mockRejectedValue(new ApiError(410, { status: 410, code: "INVITE_LINK_USED_UP" } as never));
    fireEvent.click(await screen.findByRole("button", { name: "Join Go Club" }));
    expect(await screen.findByText("This invite link doesn't work any more")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("goes to the club when Join finds them already a member (G-2)", async () => {
    renderPage({ member: { ...base, state: "ACTIVE" } });
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "ALREADY_MEMBER" } as never));
    fireEvent.click(await screen.findByRole("button", { name: "Join Go Club" }));
    expect(await screen.findByText("club home")).toBeTruthy();
  });

  it("says Joining… while it joins, and a plain line when it fails, with Join still there (G-2, G-3)", async () => {
    renderPage({ member: { ...base, state: "ACTIVE" } });
    let fail: (e: Error) => void = () => {};
    vi.mocked(api.POST).mockReturnValue(new Promise((_, reject) => { fail = reject; }) as never);
    fireEvent.click(await screen.findByRole("button", { name: "Join Go Club" }));
    const joining = await screen.findByRole("button", { name: "Joining…" });
    expect(joining.getAttribute("aria-disabled")).toBe("true");                        // IJ-2: busy, never disabled
    expect((joining as HTMLButtonElement).disabled).toBe(false);
    fail(new ApiError(500, { status: 500, code: "INTERNAL", detail: "boom" } as never));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't join. Try again.");
    expect(screen.getByRole("button", { name: "Join Go Club" })).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("tells someone a suspended club can't be joined right now, with a way to see it (IJ-1)", async () => {
    renderPage({ member: { ...base, state: "SUSPENDED" } });
    expect(await screen.findByText(wholeText("Go Club is suspended while admins look into a problem, so nobody can join right now."))).toBeTruthy();
    expect(screen.getByRole("link", { name: "See Go Club" }).getAttribute("href")).toBe("/clubs/go/about");
    expect(screen.queryByRole("button", { name: /^Join/ })).toBeNull();
  });

  it("gives a blocked person a way on (G-5)", async () => {
    renderPage({ member: { ...base, state: "BLOCKED" } });
    expect(await screen.findByText(wholeText("You can't join Go Club."))).toBeTruthy();
    expect(screen.getByRole("link", { name: "Browse clubs" })).toBeTruthy();
  });

  it("loads a link that couldn't open again with Try again (PM2-2)", async () => {
    renderPage({ member: new ApiError(500, { status: 500, code: "INTERNAL" } as never) });
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.filter((call) => (call as unknown[])[0] === "/api/invite-links/{token}").length).toBe(2));
  });

  it("treats an unknown link as a dead one", async () => {
    renderPage({ member: new ApiError(404, { status: 404, code: "INVITE_LINK_NOT_FOUND" } as never) });
    expect(await screen.findByText("This invite link doesn't work any more")).toBeTruthy();
  });
});

describe("InviteLinkPage, logged out (#1128)", () => {
  it("shows the club, never who sent it, with Log in with 42 to join", async () => {
    renderPage({ loggedIn: false, visitor: { state: "ACTIVE", club: { name: "Go Club", slug: "go", pictureUrl: null, tagline: "Stones and coffee", memberCount: null } } });
    expect(await screen.findByText("You're invited to")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Go Club" })).toBeTruthy();
    expect(screen.getByText("Stones and coffee")).toBeTruthy();
    expect(screen.queryByText(/members?$/)).toBeNull();                                 // under 10: no count (DV2-10)
    expect(screen.getByRole("button", { name: "Log in with 42 to join" })).toBeTruthy();
    expect(screen.getByText(/Clubroom is for the 42 Lisboa community/)).toBeTruthy();
    expect(screen.queryByText(/Safari/)).toBeNull();                                    // not an iPhone
  });

  it("says when a pending club opens", async () => {
    renderPage({ loggedIn: false, visitor: { state: "PENDING", club: { name: "Robot Lab", slug: "robot-lab" } } });
    expect(await screen.findByText(wholeText("Robot Lab opens soon. We'll let you in when it's approved."))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Log in/ })).toBeNull();
  });

  it("shows nothing about the club behind a dead link, and never asks to log in", async () => {
    renderPage({ loggedIn: false, visitor: { state: "UNAVAILABLE", club: null } });
    expect(await screen.findByText("This invite link doesn't work any more")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Log in/ })).toBeNull();
  });

  it("tells iPhone visitors to open it in Safari, with Copy link (R8B-3)", async () => {
    vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Discord/250", clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    renderPage({ loggedIn: false, visitor: { state: "ACTIVE", club: { name: "Go Club", slug: "go" } } });
    expect(await screen.findByText(/open it in Safari: tap the compass at the bottom right/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(window.location.href);
  });
});
