import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { JoinRequestsPage } from "./JoinRequestsPage";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const approver = { member: true, owner: true, roles: [], permissions: ["MEMBER_APPROVE"] };
const sam = { id: "r1", userId: "u2", requester: { id: "u2", login: "sam", displayName: "Sam Student" }, message: "I argue a lot", createdAt: new Date().toISOString() };

/** My membership, and the queue: each refetch of the queue returns the next answer in the list. */
function backend(membership: object, ...queues: object[][]) {
  const answers = [...queues];
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: membership });
    if (path === "/api/clubs/{clubId}/join-requests") return Promise.resolve({ data: answers.length > 1 ? answers.shift() : answers[0] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
}

/** The club frame passes the club as outlet context; here a bare Outlet does it. */
function renderPage(url = "/requests") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/requests" outletContext={{ id: "c1", name: "Debate Club" }}><JoinRequestsPage /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("JoinRequestsPage", () => {
  it("opens from a join request's notice with that card in view and focused (MS-14, #1070)", async () => {
    backend(approver, [sam]);
    renderPage("/requests?request=r1");
    await waitFor(() => expect(document.activeElement?.id).toBe("request-r1"), { timeout: 3000 });
    expect(document.getElementById("request-r1")!.hasAttribute("data-jump-target")).toBe(true);
  });

  it("lists who asked, with their message, and approves", async () => {
    backend(approver, [sam], []);
    renderPage();

    const card = (await screen.findByText("Sam Student")).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText("I argue a lot")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(vi.mocked(api.POST).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join-requests/{requestId}/approve"));
    expect(await screen.findByText("No pending requests")).toBeTruthy();                  // the queue was refetched
    expect(toast.success).toHaveBeenCalledWith("Sam Student is now a member.");
  });

  it("says when the club removed them before, and why for those who moderate (#1519, CM2-10)", async () => {
    const back = { ...sam, id: "r2", removedAt: "2026-12-03T10:00:00Z", removalReason: "Broke the club's rules" };
    backend(approver, [back], []);
    renderPage();
    const card = (await screen.findByText("Sam Student")).closest('[data-slot="card"]') as HTMLElement;
    expect(within(card).getByText((_, el) => el?.tagName === "P" && el.textContent === "Removed on Thu 3 Dec: broke the club's rules")).toBeTruthy();
  });

  it("while one request is approved, only its card waits, on the pressed button (RM-2, #1702)", async () => {
    const ana = { ...sam, id: "r2", userId: "u3", requester: { id: "u3", login: "ana", displayName: "Ana Silva" }, message: "" };
    backend(approver, [sam, ana]);
    vi.mocked(api.POST).mockImplementation((() => new Promise(() => {})) as never);   // still deciding
    renderPage();
    const samCard = (await screen.findByText("Sam Student")).closest('[data-slot="card"]') as HTMLElement;
    const anaCard = screen.getByText("Ana Silva").closest('[data-slot="card"]') as HTMLElement;
    fireEvent.click(within(samCard).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(samCard).getByRole("button", { name: "Approve" }).getAttribute("aria-busy")).toBe("true"));
    expect(within(samCard).getByRole("button", { name: "Decline" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(anaCard).getByRole("button", { name: "Approve" }).getAttribute("aria-disabled")).toBeNull();
    expect(within(anaCard).getByRole("button", { name: "Decline" }).hasAttribute("disabled")).toBe(false);
  });

  it("declines a request with Undo (E57-S03)", async () => {
    backend(approver, [sam], []);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    expect(await screen.findByText("No pending requests")).toBeTruthy();                // gone at once
    const shown = lastUndoToast(toast);
    expect(shown.message).toBe("Request from Sam Student declined.");
    shown.undo();
    expect(await screen.findByText("Sam Student")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    lastUndoToast(toast).expire();
    await waitFor(() => expect(vi.mocked(api.POST).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join-requests/{requestId}/reject"));
  });

  it("tells members without the permission, without asking the server for the queue", async () => {
    backend({ member: true, owner: false, roles: [], permissions: [] }, []);
    renderPage();

    expect(await screen.findByText("Only approvers see join requests")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith("/api/clubs/{clubId}/join-requests", expect.anything());
  });
});
