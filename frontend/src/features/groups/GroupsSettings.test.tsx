import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { GroupsSettings } from "./GroupsSettings";
import { ApiError } from "@/shared/api/errors";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn(), PATCH: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const board = { id: "g1", name: "Board", slug: "board", memberCount: 1, description: "Runs the club" };
const ada = { id: "u1", login: "ada", displayName: "Ada Lopes" };

let spaces: object[] = [];
function backend(permissions: string[], groups: object[] = [board]) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: { member: true, permissions, roles: [] } });
    if (path === "/api/clubs/{clubId}/groups") return Promise.resolve({ data: groups });
    if (path === "/api/clubs/{clubId}/spaces") return Promise.resolve({ data: spaces });
    if (path === "/api/clubs/{clubId}/groups/{groupId}/members") return Promise.resolve({ data: [{ user: ada }] });
    if (path === "/api/clubs/{clubId}/members") {                                       // the picker: owners included
      return Promise.resolve({ data: { items: [{ userId: "u9", login: "dan", displayName: "Dan Founder", owner: true }] } });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "g2", name: "Robotics team" } } as never);
  vi.mocked(api.PUT).mockResolvedValue({} as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
}

function renderPage() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/c/robotics/groups" path="/c/robotics/groups" outletContext={{ id: "c1" }}><GroupsSettings /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GroupsSettings", () => {
  it("creates a group", async () => {
    backend(["GROUP_MANAGE"]);
    renderPage();

    fireEvent.change(await screen.findByLabelText("New group name", {}, { timeout: 3000 }), { target: { value: " Robotics team " } });
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/groups",
      { params: { path: { clubId: "c1" } }, body: { name: "Robotics team", description: undefined } }));
    expect(toast.success).toHaveBeenCalledWith("Robotics team created.");
  });

  it("shows the members, adds anyone from the club (owners too) and removes them", async () => {
    backend(["GROUP_MANAGE"]);
    renderPage();

    const card = (await screen.findByText("Board", {}, { timeout: 3000 })).closest('[data-slot="card"]') as HTMLElement;
    // #1836: the description keeps its own direction, in its own span
    expect(within(card).getByText((_, el) => el?.getAttribute("data-slot") === "card-description" && el.textContent === "1 member · Runs the club")).toBeTruthy();
    expect(within(card).getByText("Runs the club").getAttribute("dir")).toBe("auto");
    fireEvent.click(within(card).getByRole("button", { name: "Members" }));
    expect(await within(card).findByText("Ada Lopes")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Remove from group: Ada Lopes" }));
    expect(within(card).queryByText("Ada Lopes")).toBeNull();                                  // gone at once, with Undo
    const shown = lastUndoToast(toast);
    expect(shown.message).toBe("Ada Lopes removed from Board.");
    shown.expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/groups/{groupId}/members/{userId}",
      { params: { path: { clubId: "c1", groupId: "g1", userId: "u1" } } }));

    fireEvent.change(within(card).getByLabelText("Add a member to Board"), { target: { value: "d" } });
    expect(within(card).getByText("Type at least 2 letters.")).toBeTruthy();                // SE-2, in every member picker
    fireEvent.change(within(card).getByLabelText("Add a member to Board"), { target: { value: "dan" } });
    fireEvent.click(await within(card).findByRole("button", { name: /Dan Founder/ }, { timeout: 3000 }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/clubs/{clubId}/groups/{groupId}/members/{userId}",
      { params: { path: { clubId: "c1", groupId: "g1", userId: "u9" } } }));
  });

  it("deletes a group after saying what it closes", async () => {
    backend(["GROUP_MANAGE"]);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    // CM2-4: it names what it closes; another group's or a shared space isn't one
    expect(await within(dialog).findByText("No space is open only to this group, so nothing closes.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete group" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/groups/{groupId}",
      { params: { path: { clubId: "c1", groupId: "g1" } } }));
  });

  it("shows a group that opens spaces I can't see read-only, saying why (#1519)", async () => {
    backend(["GROUP_MANAGE"], [{ ...board, name: "Leads", canEdit: false }]);
    renderPage();
    const card = (await screen.findByText("Leads", {}, { timeout: 3000 })).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText("Leads opens spaces you can't see, so only an owner or someone who can see every space it opens can change it.")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Delete…" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Members" }));
    expect(await within(card).findByText("Ada Lopes")).toBeTruthy();                        // still readable
    expect(within(card).queryByRole("button", { name: /Remove Ada Lopes/ })).toBeNull();
    expect(within(card).queryByLabelText("Add a member to Leads")).toBeNull();
  });

  it("says GROUP_GIVES_MORE_THAN_YOU_HAVE in its own words when the server refuses (#1519)", async () => {
    backend(["GROUP_MANAGE"], [{ ...board, name: "Leads" }]);
    vi.mocked(api.DELETE).mockRejectedValue(new ApiError(403, { status: 403, code: "GROUP_GIVES_MORE_THAN_YOU_HAVE" }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete group" }));
    expect(await within(dialog).findByText("Leads opens spaces you can't see, so only an owner or someone who can see every space it opens can change it.")).toBeTruthy();
  });

  it("names the spaces only this group opens when deleting it (CM2-4, #1079)", async () => {
    spaces = [
      { id: "s1", name: "Planning", readLevel: "GROUPS", readGroupIds: ["g1"] },
      { id: "s2", name: "leads", readLevel: "GROUPS", readGroupIds: ["g1"] },
      { id: "s3", name: "Shared", readLevel: "GROUPS", readGroupIds: ["g1", "g9"] },
      { id: "s4", name: "Lobby", readLevel: "CLUB_MEMBERS", readGroupIds: [] },
    ];
    backend(["GROUP_MANAGE"]);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Planning and leads will be readable only by owners and space managers.")).toBeTruthy();
    spaces = [];
  });

  it("is for group managers only", async () => {
    backend([]);
    renderPage();
    expect(await screen.findByText("Only group managers see this", {}, { timeout: 3000 })).toBeTruthy();
  });

  it("keeps Create group pressable and says the group needs a name, at the field (SR-2, PT-30)", async () => {
    backend(["GROUP_MANAGE"]);
    renderPage();
    const create = await screen.findByRole("button", { name: "Create group" });
    expect(create.hasAttribute("disabled")).toBe(false);
    fireEvent.click(create);
    expect(screen.getByText("Give the group a name.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("New group name"));
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("says a taken name at the field, keeping it, never \"Someone changed this\" (#1674 RG-1, #1704)", async () => {
    backend(["GROUP_MANAGE"]);
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(409, { status: 409, code: "GROUP_NAME_TAKEN", detail: "A group with this name already exists." }));
    renderPage();
    fireEvent.change(await screen.findByLabelText("New group name", {}, { timeout: 3000 }), { target: { value: "Board" } });
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    expect(await screen.findByText("There's already a group with this name.")).toBeTruthy();
    const field = screen.getByLabelText("New group name") as HTMLInputElement;
    expect(field.value).toBe("Board");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
