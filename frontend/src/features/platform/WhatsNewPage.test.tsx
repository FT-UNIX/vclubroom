import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { WhatsNewPage } from "./WhatsNewPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const changelog = {
  current: "1.5.0",
  releases: [
    { version: null, date: null, sections: [{ title: "Features", changes: [{ description: "unreleased thing" }] }] },
    { version: "1.5.0", date: "2027-01-12T10:00:00Z", sections: [{ title: "Features", changes: [{ description: "a new home", scope: "home" }, { description: "chat drafts" }] }] },
    { version: "1.4.3", date: "2026-12-01T10:00:00Z", sections: [{ title: "Fixes", changes: [{ description: "a fix" }] }] },
  ],
};

function renderPage(me: object | null, memberships: object[] = [], url = "/whats-new") {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/public/changelog" ? changelog : path === "/api/me" ? me : path === "/api/me/memberships" ? memberships : null,
  })) as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TestRouter url={url}><WhatsNewPage /></TestRouter>
  </QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("What's new (#1562, AN-6c)", () => {
  it("says Logged out once? only to an account made before the switch, or logged out, in the 14 days (FD-1, #1832)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const withEnd = { ...changelog, sessionsEndAt: yesterday };
    const show = (me: object | null) => {
      vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
        data: path === "/api/public/changelog" ? withEnd : path === "/api/me" ? me : path === "/api/me/memberships" ? [] : null,
      })) as never);
      render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/whats-new"><WhatsNewPage /></TestRouter>
      </QueryClientProvider>);
    };
    const settled = () => screen.findByRole("heading", { level: 2, name: /^1\.5\.0/ });

    show({ id: "u1", login: "new", updateCardDue: false });                  // made after the switch
    await settled();
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.some((call) => (call as unknown[])[0] === "/api/me")).toBe(true));
    expect(screen.queryByText("Logged out once?")).toBeNull();
    cleanup();

    show({ id: "u2", login: "old", updateCardDue: true });                   // made before
    await settled();
    expect(await screen.findByText("Logged out once?")).toBeTruthy();
    cleanup();

    show(null);                                                              // logged out: they're who it's for
    await settled();
    expect(await screen.findByText("Logged out once?")).toBeTruthy();
  });

  it("shows each release's notes for people, and its commits folded for developers", async () => {
    renderPage(null);
    expect(await screen.findByRole("heading", { level: 1, name: "What's new" })).toBeTruthy();
    const header = await screen.findByRole("heading", { level: 2, name: /^1\.5\.0 · 12 Jan 2027/ });
    expect(header.id).toBe("v1-5-0");
    expect(within(header).getByText("Running now")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "For everyone" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "For club owners" })).toBeNull();          // logged out: everyone's part only
    expect(screen.queryByRole("heading", { name: "For admins" })).toBeNull();
    expect(screen.getByText(/A new Home\./)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Some things have new names" })).toBeTruthy();
    expect(screen.queryByText("unreleased thing")).toBeNull();                              // developers only
    expect(screen.getByText("Small fixes and improvements.")).toBeTruthy();                // 1.4.3 has no notes

    const fold = screen.getByRole("button", { name: "Every change in 1.5.0 (2)" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("A new home")).toBeNull();
    // WN-3 (#1861): what it controls is there while closed, hidden; WN-1: the toggle wraps at 200%
    const panel = document.getElementById(fold.getAttribute("aria-controls") ?? "");
    expect(panel?.hidden).toBe(true);
    expect(fold.className.split(" ")).toEqual(expect.arrayContaining(["whitespace-normal", "max-w-full", "h-auto", "pointer-coarse:min-h-11"]));
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(panel?.hidden).toBe(false);
    expect(screen.getByText("For developers: the commits in this release.")).toBeTruthy();
    expect(screen.getByText("A new home")).toBeTruthy();
  });

  it("shows club owners and admins their sections (AN-6b)", async () => {
    renderPage({ id: "u1", login: "ana", admin: true }, [{ clubId: "c1", owner: true, roles: [] }]);
    expect(await screen.findByRole("heading", { level: 3, name: "For club owners" })).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 3, name: "For admins" })).toBeTruthy();
  });

  it("says what's loading while it loads, and its phone release picker is a 44 px target (KB-3)", async () => {
    vi.mocked(api.GET).mockImplementation((() => new Promise(() => {})) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/whats-new"><WhatsNewPage /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Loading what's new…"), { timeout: 2000 });
    cleanup();
    renderPage(null);
    expect((await screen.findByRole("combobox", { name: /Earlier releases/ })).className).toContain("min-h-11");
  });

  it("lands on a release linked by its anchor, with focus on its header", async () => {
    renderPage(null, [], "/whats-new#v1-5-0");
    const header = await screen.findByRole("heading", { level: 2, name: /^1\.5\.0/ });
    await waitFor(() => expect(document.activeElement).toBe(header));
  });

  it("gives the owners' notes by the membership's roles, as /api/me/memberships sends them (#1677 review)", async () => {
    renderPage({ id: "u1", login: "ana" }, [{ clubId: "c1", owner: false, roles: [{ name: "Member" }] }]);
    expect(await screen.findByRole("heading", { level: 3, name: "For everyone" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "For club owners" })).toBeNull();
    cleanup();
    renderPage({ id: "u1", login: "ana" }, [{ clubId: "c1", owner: false, roles: [{ name: "Member" }, { name: "Moderator" }] }]);
    expect(await screen.findByRole("heading", { level: 3, name: "For club owners" })).toBeTruthy();
  });
});
