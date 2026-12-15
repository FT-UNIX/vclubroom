import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ApprovalQueuePage } from "./ApprovalQueuePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

const pending = [
  { id: "c1", name: "Chess Club", tagline: "Blitz on Fridays", category: "Games", tags: ["chess"], status: "PENDING_APPROVAL",
    description: "**Welcome**", createdAt: new Date().toISOString() },
  { id: "c2", name: "Duplicate Club", category: "Games", tags: [], status: "PENDING_APPROVAL" },
];

beforeEach(() => {
  vi.mocked(api.GET).mockResolvedValue({ data: { items: pending, page: 0, size: 100, totalElements: 2 } } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: {} } as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderQueue() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ApprovalQueuePage />
    </QueryClientProvider>,
  );
}

const card = async (name: string) => (await screen.findByText(name)).closest('[data-slot="card"]') as HTMLElement;

describe("ApprovalQueuePage", () => {
  it("lists pending requests with a description preview", async () => {
    renderQueue();
    const chess = await card("Chess Club");
    expect(within(chess).getByText("Blitz on Fridays")).toBeTruthy();
    expect(within(chess).getByText("Join: Ask to join")).toBeTruthy();                   // FR-D1: no choice sent reads as Ask to join
    fireEvent.click(within(chess).getByRole("button", { name: "Show description" }));
    expect((await within(chess).findByText("Welcome")).tagName).toBe("STRONG");
  });

  it("approves a club", async () => {
    renderQueue();
    fireEvent.click(within(await card("Chess Club")).getByRole("button", { name: "Approve" }));
    await vi.waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/approve", { params: { path: { clubId: "c1" } } }));
  });

  it("rejects only with a reason", async () => {
    renderQueue();
    fireEvent.click(within(await card("Duplicate Club")).getByRole("button", { name: "Turn down" }));       // F1064: Turn down, not Reject

    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Turn down" });
    fireEvent.click(confirm);                                     // no reason yet
    expect(await screen.findByText("Add a reason. It goes in the audit log.")).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Same as the Chess Club" } });
    fireEvent.click(confirm);
    await vi.waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/reject",
      { params: { path: { clubId: "c2" } }, body: { reason: "Same as the Chess Club" } }));
  });

  it("says another admin decided first, and the card goes (AF-1, #1736)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(422, { status: 422, code: "CLUB_NOT_PENDING", detail: "Club is not pending." } as never));
    renderQueue();
    fireEvent.click(within(await card("Chess Club")).getByRole("button", { name: "Approve" }));
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [pending[1]], page: 0, size: 100, totalElements: 1 } } as never);
    await vi.waitFor(() => expect(screen.queryByText("Chess Club")).toBeNull());
    expect(screen.getByText("Duplicate Club")).toBeTruthy();
  });

  it("says when there is nothing to review", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [], page: 0, size: 100, totalElements: 0 } } as never);
    renderQueue();
    expect(await screen.findByText("Nothing to review")).toBeTruthy();
  });

  it("opens at a notice's request from the address, and leaves the page as it is for one that's gone (#1649)", async () => {
    window.history.replaceState(null, "", "/admin/approvals#club-c2");
    renderQueue();
    const card = (await screen.findByText("Duplicate Club")).closest("[id]") as HTMLElement;
    expect(card.id).toBe("club-c2");
    await vi.waitFor(() => expect(document.activeElement).toBe(card));
    expect(card.hasAttribute("data-jump-target")).toBe(true);
    expect(screen.queryByText("This request isn't waiting any more.")).toBeNull();
    cleanup();
    window.history.replaceState(null, "", "/admin/approvals#club-gone");
    renderQueue();
    expect(await screen.findByText("Chess Club")).toBeTruthy();
    expect(document.querySelector("[data-jump-target]")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("This request isn't waiting any more.");   // P1649-1
    window.history.replaceState(null, "", "/");
  });
});
