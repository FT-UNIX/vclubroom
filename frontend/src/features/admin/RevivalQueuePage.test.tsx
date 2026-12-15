import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { RevivalQueuePage } from "./RevivalQueuePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const pending = [
  { id: "r1", clubId: "c1", clubName: "Film Society", clubSlug: "film-society", requesterName: "Carol Silva",
    motivation: "A new promo wants the projector back.", status: "PENDING", createdAt: new Date().toISOString() },
];

beforeEach(() => {
  vi.mocked(api.GET).mockResolvedValue({ data: { items: pending, page: 0, size: 100, totalElements: 1 } } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { name: "Film Society", currentEra: 2 } } as never);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderQueue() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter><RevivalQueuePage /></TestRouter>
    </QueryClientProvider>,
  );
}

const card = async () => (await screen.findByRole("link", { name: "Film Society" })).closest('[data-slot="card"]') as HTMLElement;

describe("RevivalQueuePage", () => {
  it("shows who asks, why, and approves", async () => {
    renderQueue();
    const film = await card();
    expect(within(film).getByText(/Carol Silva wants to revive it/)).toBeTruthy();
    expect(within(film).getByText("A new promo wants the projector back.")).toBeTruthy();
    expect(within(film).getByRole("link", { name: "Film Society" }).getAttribute("href")).toBe("/c/film-society");

    fireEvent.click(within(film).getByRole("button", { name: "Approve" }));
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Film Society is back."));
    expect(api.POST).toHaveBeenCalledWith("/api/admin/revival-requests/{requestId}/approve", { params: { path: { requestId: "r1" } } });
  });

  it("turns a request down only with a reason", async () => {
    renderQueue();
    fireEvent.click(within(await card()).getByRole("button", { name: "Turn down" }));

    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Turn down" });
    fireEvent.click(confirm);                                     // no reason yet
    expect(await screen.findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Nobody to run it yet" } });
    fireEvent.click(confirm);

    await vi.waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/revival-requests/{requestId}/reject",
      { params: { path: { requestId: "r1" } }, body: { reason: "Nobody to run it yet" } }));
  });

  it("says another admin decided first, and the card goes (AF-1, #1736)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(422, { status: 422, code: "REVIVAL_NOT_PENDING", detail: "This revival request was already decided." } as never));
    renderQueue();
    fireEvent.click(within(await card()).getByRole("button", { name: "Approve" }));
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [], page: 0, size: 100, totalElements: 0 } } as never);
    await vi.waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe("Another admin already decided on this request."));
    await vi.waitFor(() => expect(screen.queryByRole("link", { name: "Film Society" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Revival requests" }));   // P1736-1: the last one
  });

  it("turning down one another admin decided closes the confirm, says so, and goes to the heading (P1736-1)", async () => {
    renderQueue();
    fireEvent.click(within(await card()).getByRole("button", { name: "Turn down" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Not now" } });
    vi.mocked(api.POST).mockRejectedValue(new ApiError(422, { status: 422, code: "REVIVAL_NOT_PENDING", detail: "Already decided." } as never));
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [], page: 0, size: 100, totalElements: 0 } } as never);
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn down" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe("Another admin already decided on this request.");
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Revival requests" })));
  });
});
