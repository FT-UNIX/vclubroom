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

const clubRoles = [
  { id: "r1", name: "Owner", system: true, owner: true, permissions: ["EVENT_MANAGE", "ROLE_MANAGE", "MEMBER_REMOVE"] },
  { id: "r3", name: "Event lead", system: false, permissions: ["EVENT_MANAGE"], memberCount: 1 },
  { id: "r4", name: "Treasurer", system: false, permissions: ["MEMBER_REMOVE"], memberCount: 2 },
  { id: "r2", name: "Member", system: true, permissions: [] },
];

function renderPage() {
  // Like the app's client (app/queryClient.ts), a 4xx is not retried.
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/c/chess/members" path="/c/chess/members" outletContext={{ id: "c1", name: "Chess Club" }}><MembersPage /></TestRouter></QueryClientProvider>);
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
