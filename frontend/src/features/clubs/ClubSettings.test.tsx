import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { Outlet } from "@/shared/navigation";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { ClubSettingsIndex, ClubSettingsLayout } from "./ClubSettingsLayout";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

function backend(membership: object, pendingRequests = 0) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: membership });
    if (path === "/api/clubs/{clubId}/join-requests") return Promise.resolve({ data: Array.from({ length: pendingRequests }, (_, i) => ({ id: `r${i}` })) });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

/** Like router.tsx: the club frame (here a bare Outlet with the club) → settings layout → tabs. */
function renderSettings(): TestRouterHandle {
  const tab = (name: string) => <h2>{name} tab</h2>;
  let router: TestRouterHandle | undefined;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/c/debate/settings" path="/c/:slug/settings"          // the app's route: the tabs link from its slug
                  layouts={[<Outlet key="frame" context={{ id: "c1", name: "Debate Club" }} />, <ClubSettingsLayout key="settings" />]}
                  routes={{
                    "/c/:slug/settings/profile": tab("Profile"),
                    "/c/:slug/settings/requests": tab("Join requests"),
                    "/c/:slug/settings/ownership": tab("Ownership"),
                    "/c/:slug/settings/roles": tab("Roles"),
                  }}
                  onReady={(handle) => { router = handle; }}>
        <ClubSettingsIndex />
      </TestRouter>
    </QueryClientProvider>,
  );
  return { location: () => router!.location(), navigate: (to) => router!.navigate(to) };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("club settings", () => {
  it("says a page opened by its address without the permission can't be managed, with the way back (CM2-4, #1079)", async () => {
    backend({ member: true, owner: false, permissions: ["MEMBER_APPROVE"] });
    const router = renderSettings();
    expect(await screen.findByRole("heading", { name: "Join requests tab" }, { timeout: 3000 })).toBeTruthy();
    await router.navigate("/c/debate/settings/roles");
    expect(await screen.findByText("You can't manage roles in Debate Club.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Roles tab" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to Debate Club" }).getAttribute("href")).toBe("/c/debate");
  });

  it("shows an owner every tab they may use, with the pending requests count, and opens the first", async () => {
    backend({ member: true, owner: true, permissions: ["CLUB_SETTINGS_MANAGE", "MEMBER_APPROVE"] }, 2);
    const router = renderSettings();

    expect(await screen.findByRole("heading", { name: "Profile tab" }, { timeout: 3000 })).toBeTruthy();   // cold workers are slow
    expect(router.location().pathname).toBe("/c/debate/settings/profile");
    expect(screen.getByRole("heading", { name: "Club settings", level: 2 })).toBeTruthy();  // under the club's h1
    const tabs = screen.getByRole("navigation", { name: "Club settings" });
    expect(await within(tabs).findByLabelText("2 pending")).toBeTruthy();                  // its own request: wait for it
    expect(within(tabs).getAllByRole("link").map((link) => link.textContent)).toEqual(["Profile", "Join requests2", "Invite links", "Ownership"]);
    // The open tab is marked, by more than colour, and every tab links from the club's address (S05 design review)
    expect(within(tabs).getByRole("link", { name: "Profile" }).getAttribute("aria-current")).toBe("page");
    expect(within(tabs).getByRole("link", { name: "Ownership" }).getAttribute("href")).toBe("/c/debate/settings/ownership");
  });

  it("opens Join requests for a member who may only approve", async () => {
    backend({ member: true, owner: false, permissions: ["MEMBER_APPROVE"] });
    const router = renderSettings();

    expect(await screen.findByRole("heading", { name: "Join requests tab" })).toBeTruthy();
    expect(router.location().pathname).toBe("/c/debate/settings/requests");
  });

  it("has nothing for a plain member", async () => {
    backend({ member: true, owner: false, permissions: [] });
    renderSettings();

    expect(await screen.findByText("Nothing to manage here")).toBeTruthy();
  });
});
