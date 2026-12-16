import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { RolesEditor } from "./RolesEditor";
import { wholeText } from "@/shared/ui/wholeText";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const catalogue = [
  { code: "EVENT_MANAGE", label: "Manage events", description: "Schedule, edit and cancel club events." },
  { code: "ROLE_MANAGE", label: "Manage roles", description: "Create roles and give them to members." },
  { code: "MEMBER_REMOVE", label: "Remove members", description: "Remove members who are not owners." },
];
const roles = [
  { id: "r0", name: "Owner", color: "#f59e0b", system: true, owner: true, permissions: ["EVENT_MANAGE", "ROLE_MANAGE", "MEMBER_REMOVE"], memberCount: 1 },
  { id: "r1", name: "Event lead", color: "#10b981", system: false, owner: false, permissions: ["EVENT_MANAGE"], memberCount: 2 },
  { id: "r2", name: "Member", color: "#64748b", system: true, owner: false, permissions: [], memberCount: 5 },
];

function renderEditor(permissions: string[], list: object[] = roles, myRoles: object[] = []) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/permissions" ? catalogue : path === "/api/clubs/{clubId}/roles" ? list
      : path === "/api/clubs/{clubId}/members" ? { items: [{ userId: "u7", displayName: "Mia Costa" }, { userId: "u8", displayName: "Rui Silva" }], page: 0, size: 50, totalElements: 2 }
      : { member: true, owner: false, roles: myRoles, permissions },
  })) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "r3", name: "Board" } } as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/c/chess/roles" path="/c/chess/roles" outletContext={{ id: "c1" }}><RolesEditor /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RolesEditor", () => {
  it("shows the roles; Owner never changes, Member keeps its name, custom roles can go", async () => {
    renderEditor(["ROLE_MANAGE", "EVENT_MANAGE", "MEMBER_REMOVE"]);
    const list = await screen.findByRole("list", { name: "Roles" }, { timeout: 3000 });
    const [owner, lead, member] = within(list).getAllByRole("listitem");
    expect(within(owner!).getByText("Every permission, always.")).toBeTruthy();
    expect(within(owner!).queryByRole("button")).toBeNull();
    expect(within(lead!).getByText("Manage events")).toBeTruthy();
    expect(within(member!).getByRole("button", { name: "Edit permissions" })).toBeTruthy();
    expect(within(member!).queryByRole("button", { name: "Delete…" })).toBeNull();

    fireEvent.click(within(lead!).getByRole("button", { name: "Delete…" }));
    // CM2-2 (UXM-203): who loses it, and that they're told
    expect(await screen.findByRole("heading", { name: "Mia and Rui lose Event lead." })).toBeTruthy();
    expect(screen.getByText("They're told.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete role" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/roles/{roleId}",
      { params: { path: { clubId: "c1", roleId: "r1" } } }));
  });

  it("asks before giving every member a power, naming how many and that newcomers get it too (CM2-2)", async () => {
    renderEditor(["EVENT_MANAGE", "ROLE_MANAGE"]);
    const member = (await screen.findByText("Member", {}, { timeout: 3000 })).closest("li")!;
    fireEvent.click(within(member as HTMLElement).getByRole("button", { name: "Edit permissions" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("checkbox")[0]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("All 5 members will be able to manage events, and so will everyone who joins.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Change what every member can do?" })).toBeTruthy();
  });

  it("warns before taking a power off a role I hold, when no other role of mine gives it (CM2-2)", async () => {
    renderEditor(["EVENT_MANAGE", "ROLE_MANAGE"], roles, [{ id: "r1", name: "Event lead" }]);
    const lead = (await screen.findByText("Event lead", {}, { timeout: 3000 })).closest("li")!;
    fireEvent.click(within(lead as HTMLElement).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("checkbox")[0]!);                          // Manage events off
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("You'll lose Manage events and won't be able to undo this yourself.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep it" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove it" })).toBeTruthy();
  });

  it("creates a role with only the permissions you hold", async () => {
    renderEditor(["ROLE_MANAGE", "EVENT_MANAGE"]);
    fireEvent.click(await screen.findByRole("button", { name: "New role" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("checkbox", { name: /Remove members/ }).hasAttribute("data-disabled")).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Board " } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Manage events/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create role" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/roles",
      { params: { path: { clubId: "c1" } }, body: { name: "Board", color: "#10b981", permissions: ["EVENT_MANAGE"] } }));
    expect(toast.success).toHaveBeenCalledWith("Board created.");
  });

  it("shows a role at my level read-only, saying only an owner changes it (CS-U2, U-299 A)", async () => {
    const moderator = { id: "r5", name: "Moderator", color: "#10b981", system: false, owner: false, permissions: ["EVENT_MANAGE", "ROLE_MANAGE"], memberCount: 1 };
    renderEditor(["EVENT_MANAGE", "ROLE_MANAGE"], [...roles, moderator]);
    const said = await screen.findByText(wholeText("Moderator has every power you have, so only an owner can change it."), {}, { timeout: 3000 });
    const row = said.closest("li") as HTMLElement;
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["View"]);         // RC-1: View only
    expect(within(row).getByText("Manage roles")).toBeTruthy();                                    // its powers still show
    const lead = screen.getByText("Event lead").closest("li") as HTMLElement;
    expect(within(lead).getByRole("button", { name: "Edit" })).toBeTruthy();                       // below me

    // RC-1 (#1519): View opens the role read-only: its powers ticked and locked, Close only, never Save or Delete
    fireEvent.click(within(row).getByRole("button", { name: "View" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Moderator" })).toBeTruthy();
    expect(within(dialog).queryByLabelText("Name")).toBeNull();
    const boxes = within(dialog).getAllByRole("checkbox");
    expect(boxes.every((box) => box.getAttribute("aria-disabled") === "true" || box.hasAttribute("disabled") || box.hasAttribute("data-disabled"))).toBe(true);
    expect(boxes.filter((box) => box.getAttribute("aria-checked") === "true")).toHaveLength(2);
    for (const name of ["Save", "Cancel", /Delete/]) expect(within(dialog).queryByRole("button", { name })).toBeNull();
    const closes = within(dialog).getAllByRole("button", { name: "Close" });                       // the footer's, and the corner X
    fireEvent.click(closes.find((b) => b.textContent?.trim() === "Close")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.POST).not.toHaveBeenCalled();
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("says a refused save under the list, in the dialog (CS-U2)", async () => {
    renderEditor(["ROLE_MANAGE", "EVENT_MANAGE"]);
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(403, { status: 403, code: "ROLE_WOULD_EQUAL_YOU",
      detail: "Board would have every power you have, so only an owner can do that." } as never));
    fireEvent.click(await screen.findByRole("button", { name: /New role/ }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Board" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create role" }));
    const said = await within(dialog).findByRole("alert");
    expect(said.textContent).toBe("Board would have every power you have, so only an owner can do that.");
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks before Cancel or Esc drops a role's changes, and Keep editing keeps them (IV17-2, #1385)", async () => {
    renderEditor(["EVENT_MANAGE", "ROLE_MANAGE"]);
    fireEvent.click(await screen.findByRole("button", { name: "New role" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Board" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("heading", { name: "Discard changes?" })).toBeTruthy();
    expect(screen.getByText("The new role won't be created.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Discard changes?" })).toBeNull());
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Board");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
