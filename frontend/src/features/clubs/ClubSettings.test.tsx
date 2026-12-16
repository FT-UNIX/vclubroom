import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { Outlet } from "@/shared/navigation";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { ClubSettingsIndex, ClubSettingsLayout } from "./ClubSettingsLayout";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { info: vi.fn(), success: vi.fn(), error: vi.fn() }) }));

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

  it("moves on to the first tab left, saying so, when a role is taken away while its tab is open (CS-1, #1456)", async () => {
    let held = ["ROLE_MANAGE", "MEMBER_APPROVE"];
    vi.mocked(api.GET).mockImplementation(((path: string) => {
      if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: { member: true, owner: false, permissions: held } });
      if (path === "/api/clubs/{clubId}/join-requests") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    }) as never);
    function Roles() {                                          // the tab's own data: refused once the role is gone
      const { refetch } = useQuery({ queryKey: ["roles-tab"], retry: false,
        queryFn: () => (held.includes("ROLE_MANAGE") ? Promise.resolve([]) : Promise.reject(new ApiError(403, { status: 403, code: "FORBIDDEN" } as never))) });
      return <><h2>Roles tab</h2><button type="button" onClick={() => void refetch()}>Refresh</button></>;
    }
    let router: TestRouterHandle | undefined;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/c/debate/settings/requests" path="/c/:slug/settings/requests"
                    layouts={[<Outlet key="frame" context={{ id: "c1", name: "Debate Club" }} />, <ClubSettingsLayout key="settings" />]}
                    routes={{ "/c/:slug/settings/roles": <Roles /> }} onReady={(handle) => { router = handle; }}>
          <h2>Join requests tab</h2>
        </TestRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Join requests tab" })).toBeTruthy();
    await act(async () => { await router!.navigate("/c/debate/settings/roles"); });
    expect(await screen.findByRole("heading", { name: "Roles tab" })).toBeTruthy();
    held = ["MEMBER_APPROVE"];                                  // taken away meanwhile; the page's next ask is refused
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(router!.location().pathname).toBe("/c/debate/settings/requests"));
    expect(toast.info).toHaveBeenCalledWith("You don't manage Roles in Debate Club any more.");
  });

  it("the founder's club being approved never says Profile was lost, while membership/me catches up (FS-1, #1876)", async () => {
    let approved = false;
    vi.mocked(api.GET).mockImplementation(((path: string) => {
      if (path === "/api/me") return Promise.resolve({ data: { id: "u-founder", login: "ana" } });
      if (path === "/api/clubs/{clubId}/membership/me") {
        // before approval the founder isn't a member; after it the server says owner, a moment later than the club
        const answer = approved ? { member: true, owner: true, permissions: ["CLUB_SETTINGS_MANAGE"] } : { member: false, owner: false, permissions: [] };
        return new Promise((done) => setTimeout(() => done({ data: answer }), approved ? 100 : 0));
      }
      if (path === "/api/clubs/{clubId}/join-requests") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    }) as never);
    function Frame() {                                          // the club frame: the club refetch brings ACTIVE first
      const [status, setStatus] = useState("PENDING_APPROVAL");
      return <>
        <button type="button" onClick={() => { approved = true; setStatus("ACTIVE"); }}>Approve</button>
        <Outlet context={{ id: "c1", name: "Debate Club", status, founderId: "u-founder" }} />
      </>;
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/c/debate/settings/profile" path="/c/:slug/settings/profile"
                    layouts={[<Frame key="frame" />, <ClubSettingsLayout key="settings" />]}>
          <h2>Profile tab</h2>
        </TestRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Profile tab" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await new Promise((done) => setTimeout(done, 250));        // past membership/me's late answer
    expect(toast.info).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Profile tab" })).toBeTruthy();
    expect(screen.queryByText(/can't manage/)).toBeNull();
  });
});
