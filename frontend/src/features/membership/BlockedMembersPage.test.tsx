import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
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

  it("says who blocked them, with their role, and why (CB-3, #1142)", async () => {
    backend(["MEMBER_REMOVE"], [
      { userId: "u2", login: "rui", displayName: "Rui Costa", blockedAt: "2026-12-12T10:00:00Z", canUnblock: true,
        blockedBy: { userId: "u9", name: "Carol Silva", role: "Moderator" }, reason: "Spam in three spaces" },
      { userId: "u3", login: "ana", displayName: "Ana Neves", blockedAt: "2026-12-12T10:00:00Z", canUnblock: true, blockedBy: null },
    ]);
    renderPage();
    // NX-W3: the when is a <time> of its own, so match each line's whole text
    const line = (start: string) => screen.getAllByText((_, el) => el?.tagName === "P" && !!el.textContent?.startsWith(start))[0]!;
    await screen.findByText("Rui Costa");
    expect(line("@rui · Blocked").textContent).toMatch(/^@rui · Blocked .+ by Carol Silva \(Moderator\)$/);
    expect(line("@rui · Blocked").querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-12T10:00:00Z");
    expect(line("Reason:").textContent).toBe("Reason: Spam in three spaces");
    expect(line("Reason:").querySelector("[dir=auto]")?.textContent).toBe("Spam in three spaces");
    expect(line("@ana · Blocked").textContent).not.toContain(" by ");          // the blocker left the club: just when
    expect(screen.getByRole("button", { name: "Unblock Ana Neves" })).toBeTruthy();
  });

  it("offers no Unblock where the blocker outranks me, and says who can (CB-3)", async () => {
    backend(["MEMBER_REMOVE"], [{ userId: "u2", login: "rui", displayName: "Rui Costa", blockedAt: "2026-12-12T10:00:00Z", canUnblock: false,
      blockedBy: { userId: "u9", name: "Carol Silva", role: "Admin" } }]);
    renderPage();
    expect(await screen.findByText("Carol or someone with a higher role can unblock them.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Unblock/ })).toBeNull();
  });

  it("says BLOCK_OUTRANKED in words when the page was from before (CB-3)", async () => {
    backend(["MEMBER_REMOVE"], [{ userId: "u2", login: "rui", displayName: "Rui Costa", blockedAt: "2026-12-12T10:00:00Z", canUnblock: true,
      blockedBy: { userId: "u9", name: "Carol Silva", role: "Admin" } }]);
    vi.mocked(api.DELETE).mockRejectedValue(new ApiError(403, { status: 403, code: "BLOCK_OUTRANKED" } as never));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Unblock Rui Costa" }));
    lastUndoToast(toast).expire();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toBe("Carol Silva blocked them, so only Carol or someone with a higher role can unblock them.");
    expect(await screen.findByRole("button", { name: "Unblock Rui Costa" })).toBeTruthy();   // back in the list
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
    expect(await screen.findByText("This page isn't available.")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith("/api/clubs/{clubId}/blocked-members", expect.anything());
  });
});
