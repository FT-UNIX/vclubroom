import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { OwnershipInvitations } from "./OwnershipInvitations";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const transfer = {
  id: "i1", clubId: "c1", clubSlug: "rowing", clubName: "Rowing Club", transfer: true,
  invitedBy: { id: "u1", displayName: "Ada Founder" }, expiresAt: "2026-10-25T10:00:00Z",
};

/** Each GET of the inbox returns the next answer: the invitation, then nothing once it is answered. */
function backend(...answers: object[][]) {
  vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: answers.length > 1 ? answers.shift() : answers[0] })) as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
}

function renderInbox() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter><OwnershipInvitations /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OwnershipInvitations", () => {
  it("shows who invites me to which club, and accepting makes it go away", async () => {
    backend([transfer], []);
    renderInbox();

    expect(await screen.findByText(/invited you to take over/)).toBeTruthy();                          // OW-5
    expect(screen.getByRole("link", { name: "Rowing Club" }).getAttribute("href")).toBe("/c/rowing");
    expect(screen.getByText(/steps down when you accept\./)).toBeTruthy();
    expect(screen.getByText(/^Answer by /)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Waiting on you" })).toBeTruthy();                 // R7F-17
    fireEvent.click(screen.getByRole("button", { name: "Accept: take over Rowing Club" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/ownership-invitations/{invitationId}/accept",
      { params: { path: { invitationId: "i1" } } }));
    // #1738: under a combined run's load the answer and the refetch outlast waitFor's 1 s, so wait on each outcome
    await waitFor(() => expect(screen.queryByRole("list", { name: "Ownership invitations" })).toBeNull(), { timeout: 5_000 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Invitation accepted. You own Rowing Club."), { timeout: 5_000 });
  }, 20_000);

  it("declines with Undo: the invitation goes at once, the decline when the toast runs out", async () => {
    backend([transfer], []);
    renderInbox();

    fireEvent.click(await screen.findByRole("button", { name: "No thanks to taking over Rowing Club" }));
    expect(screen.queryByRole("button", { name: /^No thanks/ })).toBeNull();
    const shown = lastUndoToast(toast);
    expect(shown.message).toBe("Invitation declined.");
    expect(api.POST).not.toHaveBeenCalled();
    shown.expire();
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/ownership-invitations/{invitationId}/decline",
      { params: { path: { invitationId: "i1" } } }));
  });

  it("names the buttons by club, and after declining one, focus moves to the next (R7F-17)", async () => {
    backend([{ ...transfer, transfer: false }, { ...transfer, id: "i2", clubName: "Chess Club", clubSlug: "chess", transfer: false }]);
    renderInbox();

    fireEvent.click(await screen.findByRole("button", { name: "No thanks to co-owning Rowing Club" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("ownership-invitation-i2"));
    expect(screen.getByRole("button", { name: "Accept: co-own Chess Club" })).toBeTruthy();
  });

  it("shows nothing without invitations", async () => {
    backend([]);
    renderInbox();
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(screen.queryByRole("list")).toBeNull();
  });
});
