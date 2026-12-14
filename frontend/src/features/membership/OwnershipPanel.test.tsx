import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { OwnershipPanel } from "./OwnershipPanel";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "u1" } }) }));

const ada = { id: "u1", login: "ada", displayName: "Ada Founder" };
const sam = { id: "u2", login: "sam", displayName: "Sam Student" };
const owner = { member: true, owner: true, roles: [], permissions: [] };

function backend({ owners = [ada], invitations = [] as object[] } = {}) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: owner });
    if (path === "/api/clubs/{clubId}/member-summary") return Promise.resolve({ data: { memberCount: 3, owners } });
    if (path === "/api/clubs/{clubId}/ownership-invitations") return Promise.resolve({ data: invitations });
    if (path === "/api/clubs/{clubId}/members") {                              // the picker searches members (E07-S04)
      return Promise.resolve({ data: { items: [{ userId: ada.id, login: "ada", displayName: "Ada Founder", owner: true },
        { userId: sam.id, login: "sam", displayName: "Sam Student", owner: false }], totalElements: 2 } });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
}

function renderPanel(url = "/ownership") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/ownership" routes={{ "/c/rowing": <p>club home</p> }} outletContext={{ id: "c1", slug: "rowing", name: "Rowing Club" }}><OwnershipPanel /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OwnershipPanel", () => {
  it("lands ready to invite again from FC-8's notice: the member search focused (MS-14, #1070)", async () => {
    backend();
    renderPanel("/ownership?focus=invite-again");
    const search = await screen.findByLabelText("Search members", {}, { timeout: 3000 });
    await waitFor(() => expect(document.activeElement).toBe(search));
  });

  it("transfers ownership to a member found by search", async () => {
    backend();
    renderPanel();

    expect(await screen.findByText("You")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));                     // OW-2: says why, at the picker
    expect(screen.getByText("Choose someone first.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search members" }));
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search members" }), { target: { value: "sam" } });
    fireEvent.click(await screen.findByRole("button", { name: /Sam Student/ }));
    fireEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/ownership-invitations",
      { params: { path: { clubId: "c1" } }, body: { inviteeId: "u2", transfer: true } }));
    expect(toast.success).toHaveBeenCalledWith("Invitation sent to Sam Student.");
  });

  it("lists pending invitations with a way to withdraw them (OW-1)", async () => {
    backend({ invitations: [{ id: "i1", invitee: sam, transfer: true, expiresAt: "2026-10-25T10:00:00Z" }] });
    renderPanel();

    expect(await screen.findByText("Waiting for an answer")).toBeTruthy();
    expect(screen.getByText("Transfer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/ownership-invitations/{invitationId}",
      { params: { path: { invitationId: "i1" } } }));
  });

  it("explains why the only owner cannot step down", async () => {
    backend();
    renderPanel();

    expect(await screen.findByText("You're the only owner. Invite a co-owner or transfer ownership first, so the club keeps an owner.")).toBeTruthy();
    expect(screen.getByText(/^Owners can't remove each other\. Ask Clubroom admins\./)).toBeTruthy();   // OW-6
    expect(screen.getByRole("link", { name: "Help & feedback" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Step down as owner" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets a co-owner step down after confirming, then leaves the settings", async () => {
    backend({ owners: [ada, sam] });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Step down as owner" }));
    fireEvent.click(await screen.findByRole("button", { name: "Step down" }));

    expect(await screen.findByText("club home")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/owners/me/step-down", { params: { path: { clubId: "c1" } } });
    expect(toast.success).toHaveBeenCalledWith("You're no longer an owner of Rowing Club.");
  });
});
