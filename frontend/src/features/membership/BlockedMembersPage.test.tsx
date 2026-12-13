import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { BlockedMembersPage } from "./BlockedMembersPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function backend(permissions: string[], blocked: unknown[]) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/clubs/{clubId}/membership/me" ? { member: true, permissions, roles: [] } : blocked,
  })) as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
}

function renderPage() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TestRouter url="/c/chess/settings/blocked" path="/c/chess/settings/blocked" outletContext={{ id: "c1", name: "Chess Club" }}><BlockedMembersPage /></TestRouter>
  </QueryClientProvider>);
}

describe("Blocked from {club} (#1185)", () => {
  it("lists who is blocked, and unblocks with Undo for 10 s (WQ-2)", async () => {
    backend(["MEMBER_REMOVE"], [{ userId: "u2", login: "bob", displayName: "Bob Martins", blockedAt: "2026-12-12T10:00:00Z" }]);
    renderPage();
    expect(await screen.findByRole("heading", { name: "Blocked from Chess Club" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unblock Bob Martins" }));
    const shown = lastUndoToast(toast);
    expect(shown.message).toBe("Bob Martins can join again.");
    expect(api.DELETE).not.toHaveBeenCalled();
    shown.expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalled());
    expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/members/{userId}/block", { params: { path: { clubId: "c1", userId: "u2" } } });
  });

  it("says when nobody is blocked", async () => {
    backend(["MEMBER_REMOVE"], []);
    renderPage();
    expect(await screen.findByText("Nobody is blocked")).toBeTruthy();
  });

  it("says when the list couldn't load, with Try again (WQ-1)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/clubs/{clubId}/membership/me"
      ? Promise.resolve({ data: { member: true, permissions: ["MEMBER_REMOVE"], roles: [] } })
      : Promise.reject(new Error("down"))) as never);
    renderPage();
    expect(await screen.findByRole("heading", { name: "Couldn't load blocked people" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("stays closed without the permission", async () => {
    backend([], []);
    renderPage();
    expect(await screen.findByText("Only people who can remove members see this list.")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith("/api/clubs/{clubId}/blocked-members", expect.anything());
  });
});
