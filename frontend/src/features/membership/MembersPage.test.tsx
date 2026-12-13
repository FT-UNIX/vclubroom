import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { MembersPage } from "./MembersPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), DELETE: vi.fn(), PUT: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const owner = { userId: "u1", login: "ada", displayName: "Ada Founder", owner: true, joinedAt: "2026-10-18T10:00:00Z",
  roles: [{ id: "r1", name: "Owner", system: true }, { id: "r2", name: "Member", system: true }] };
const bob = { userId: "u2", login: "bob", displayName: "Bob Martins", owner: false, joinedAt: "2026-10-19T10:00:00Z",
  roles: [{ id: "r2", name: "Member", system: true }] };

function backend(permissions: string[], members: unknown = { items: [owner, bob], page: 0, size: 50, totalElements: 2 }) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: { member: true, permissions, roles: [] } });
    if (path === "/api/clubs/{clubId}/roles") return Promise.resolve({ data: clubRoles });
    return members instanceof Error ? Promise.reject(members) : Promise.resolve({ data: members });
  }) as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  vi.mocked(api.PUT).mockResolvedValue({} as never);
}

/** How many times `path` was read (the mocked GET's calls are typed never). */
function reads(path: string) {
  return (vi.mocked(api.GET).mock.calls as unknown as [string][]).filter(([called]) => called === path).length;
}

const clubRoles = [
  { id: "r1", name: "Owner", system: true, owner: true, permissions: ["EVENT_MANAGE", "ROLE_MANAGE", "MEMBER_REMOVE"] },
  { id: "r3", name: "Event lead", system: false, permissions: ["EVENT_MANAGE"], memberCount: 1 },
  { id: "r4", name: "Treasurer", system: false, permissions: ["MEMBER_REMOVE"], memberCount: 2 },
  { id: "r2", name: "Member", system: true, permissions: [] },
];

function renderPage(club: { status?: string } = {}) {
  // Like the app's client (app/queryClient.ts), a 4xx is not retried.
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/c/chess/members" path="/c/chess/members" outletContext={{ id: "c1", name: "Chess Club", ...club }}><MembersPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MembersPage", () => {
  it("lists members with their roles; an owner removes a member, never an owner", async () => {
    backend(["MEMBER_REMOVE"]);
    renderPage();

    const list = await screen.findByRole("list", { name: "Members" }, { timeout: 3000 });
    expect(within(list).getByText("Owner")).toBeTruthy();
    expect(within(list).queryByText("Member")).toBeNull();                          // everyone is one
    expect(screen.getByText("2 members")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Members", level: 2 })).toBeTruthy();      // under the club's h1
    expect(screen.queryByRole("button", { name: "Remove Ada Founder" })).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "Remove Bob Martins" }));
    const removing = await screen.findByRole("dialog");
    fireEvent.click(within(removing).getByRole("radio", { name: "1. Be respectful" }));          // with a reason (#1185)
    fireEvent.click(within(removing).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bob Martins was removed."));
    expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/members/{userId}",
      { params: { path: { clubId: "c1", userId: "u2" } }, body: { reason: "Rule 1: Be respectful" } });
  });

  it("removes and blocks, saying where to undo it (#1185)", async () => {
    backend(["MEMBER_REMOVE"]);
    vi.mocked(api.POST).mockResolvedValue({} as never);
    renderPage();

    expect(screen.queryByRole("button", { name: "Remove and block Ada Founder" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Remove and block Bob Martins" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("until someone unblocks them in Club settings › Blocked. What they posted stays.");
    fireEvent.click(within(dialog).getByRole("radio", { name: "9. No spam, scams or piracy" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove and block" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bob Martins was removed and blocked."));
    expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/members/{userId}/block",
      { params: { path: { clubId: "c1", userId: "u2" } }, body: { reason: "Rule 9: No spam, scams or piracy" } });
  });

  it("offers Remove only where all the member's roles are within mine; a stale page says why and reads the rows again (MB-1, #1079)", async () => {
    const cy = { userId: "u3", login: "cy", displayName: "Cy Lead", owner: false, joinedAt: "2026-10-20T10:00:00Z",
      roles: [{ id: "r3", name: "Event lead", system: false }, { id: "r2", name: "Member", system: true }] };
    const dee = { userId: "u4", login: "dee", displayName: "Dee Treasurer", owner: false, joinedAt: "2026-10-21T10:00:00Z",
      roles: [{ id: "r4", name: "Treasurer", system: false }, { id: "r2", name: "Member", system: true }] };
    backend(["MEMBER_REMOVE"], { items: [owner, bob, cy, dee], page: 0, size: 50, totalElements: 4 });
    renderPage();

    expect(await screen.findByRole("button", { name: "Remove Bob Martins" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Dee Treasurer" })).toBeTruthy();          // Treasurer: MEMBER_REMOVE, mine too
    expect(screen.queryByRole("button", { name: "Remove Cy Lead" })).toBeNull();              // Event lead can do more than I can
    expect(screen.queryByRole("button", { name: "Remove and block Cy Lead" })).toBeNull();
    expect(screen.getAllByText("Has powers you don't have")).toHaveLength(1);                // only on Cy's row

    // the page is older than Dee's new role
    vi.mocked(api.DELETE).mockRejectedValueOnce(new ApiError(403, { status: 403, code: "MEMBER_ABOVE_YOU",
      detail: "You can only act on members whose permissions you also have." } as never));
    const before = reads("/api/clubs/{clubId}/members");
    fireEvent.click(screen.getByRole("button", { name: "Remove Dee Treasurer" }));
    const removing = await screen.findByRole("dialog");
    fireEvent.click(within(removing).getByRole("radio", { name: "1. Be respectful" }));
    fireEvent.click(within(removing).getByRole("button", { name: "Remove" }));
    expect((await within(removing).findByRole("alert")).textContent).toBe("You can only act on members whose permissions you also have.");
    await waitFor(() => expect(reads("/api/clubs/{clubId}/members")).toBeGreaterThan(before));
  });

  it("never offers Remove on my own row, and nothing to change in a club that isn't active (#1079 review)", async () => {
    backend(["MEMBER_REMOVE", "ROLE_MANAGE"]);
    const get = vi.mocked(api.GET).getMockImplementation() as unknown as (path: string, init: unknown) => Promise<unknown>;
    vi.mocked(api.GET).mockImplementation(((path: string, init: unknown) => path === "/api/me"
      ? Promise.resolve({ data: { id: "u2", login: "bob", displayName: "Bob Martins" } }) : get(path, init)) as never);
    renderPage();
    await screen.findByRole("list", { name: "Members" }, { timeout: 3000 });
    await waitFor(() => expect(reads("/api/me")).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove Bob Martins" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Remove and block Bob Martins" })).toBeNull();
    cleanup();

    backend(["MEMBER_REMOVE", "ROLE_MANAGE"]);
    renderPage({ status: "ARCHIVED" });
    await screen.findByRole("list", { name: "Members" }, { timeout: 3000 });
    expect(screen.queryByRole("button", { name: /^Remove|^Roles of/ })).toBeNull();
  });

  it("searches, and shows no remove buttons without the permission", async () => {
    backend([]);
    renderPage();
    await screen.findByRole("list", { name: "Members" }, { timeout: 3000 });
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search members" }), { target: { value: "bob" } });
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/members",
      { params: { path: { clubId: "c1" }, query: { query: "bob", page: 0, size: 50 } } }));
  });

  it("gives out custom roles within the manager's own permissions (E13-S02)", async () => {
    backend(["ROLE_MANAGE", "EVENT_MANAGE"]);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Roles of Bob Martins" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    expect((await within(dialog).findByRole("checkbox", { name: /Treasurer/ })).hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Event lead/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save roles" }));

    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/clubs/{clubId}/members/{userId}/roles",
      { params: { path: { clubId: "c1", userId: "u2" } }, body: { roleIds: ["r3"] } }));
    expect(screen.queryByRole("button", { name: "Roles of Ada Founder" })).toBeNull();          // owners: Ownership tab
  });

  it("offers Roles… only where the member's roles are all within mine, as Remove (F1079-1)", async () => {
    const dee = { userId: "u4", login: "dee", displayName: "Dee Treasurer", owner: false, joinedAt: "2026-10-21T10:00:00Z",
      roles: [{ id: "r4", name: "Treasurer", system: false }, { id: "r2", name: "Member", system: true }] };
    backend(["ROLE_MANAGE", "EVENT_MANAGE"], { items: [owner, bob, dee], page: 0, size: 50, totalElements: 3 });
    renderPage();
    expect(await screen.findByRole("button", { name: "Roles of Bob Martins" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Roles of Dee Treasurer" })).toBeNull();      // Treasurer can remove members; I can't
  });

  it("tells visitors the list is for members", async () => {
    backend([], new ApiError(403, { status: 403, code: "MEMBERS_ONLY" }));
    renderPage();
    expect(await screen.findByText("Members only", {}, { timeout: 3000 })).toBeTruthy();
  });

  it("offers Remove and Roles only on members whose every power I have, as the server allows (R2C-1, #1079)", async () => {
    const carl = { userId: "u3", login: "carl", displayName: "Carl Events", owner: false, joinedAt: "2026-10-20T10:00:00Z",
      roles: [{ id: "r3", name: "Event lead", system: false }, { id: "r2", name: "Member", system: true }] };
    backend(["MEMBER_REMOVE", "ROLE_MANAGE"], { items: [owner, bob, carl], page: 0, size: 50, totalElements: 3 });
    renderPage();

    expect(await screen.findByRole("button", { name: "Remove Bob Martins" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Roles of Bob Martins" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Carl Events" })).toBeNull();     // Event lead: a power I lack
    expect(screen.queryByRole("button", { name: "Roles of Carl Events" })).toBeNull();
    expect(screen.getByText("Has powers you don't have")).toBeTruthy();
  });

  it("filters by role, for the roles someone holds (R2C-11)", async () => {
    backend(["MEMBER_REMOVE"]);
    renderPage();
    const filter = await screen.findByRole("group", { name: "Show members with a role" });
    fireEvent.click(within(filter).getByRole("button", { name: "Treasurer" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/members",
      expect.objectContaining({ params: expect.objectContaining({ query: expect.objectContaining({ roleId: "r4" }) }) })));
  });
});
