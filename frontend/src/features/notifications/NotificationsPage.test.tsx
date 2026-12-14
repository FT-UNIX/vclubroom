import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { NotificationsPage } from "./NotificationsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

const unread = { id: "n1", type: "NEW_COMMENT", title: "New comment on your post", body: "See you there", link: "/posts/p1", read: false, createdAt: new Date().toISOString() };
const read = { id: "n2", type: "CLUB_APPROVED", title: "Chess Club is approved", link: "/c/chess", read: true, createdAt: new Date().toISOString() };

function renderPage(count = 1, url = "/notifications") {
  vi.mocked(api.GET).mockImplementation(((path: string, init?: { params: { query: { unreadOnly?: boolean } } }) => Promise.resolve({
    data: path === "/api/notifications/unread-count" ? { count }
      : { items: count === 0 ? [read] : init?.params.query.unreadOnly ? [unread] : [unread, read], nextCursor: null },
  })) as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={url}><NotificationsPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NotificationsPage", () => {
  it("opens a notice with nowhere else to go at itself, never a dead tap (MS-14, #1070)", async () => {
    renderPage(1, "/notifications?notice=n2");
    await waitFor(() => expect(document.activeElement?.id).toBe("notice-n2"), { timeout: 3000 });
  });

  it("shows a notice's body in full here; the bell keeps two lines (NT-1, #1070)", async () => {
    renderPage();
    const body = await screen.findByText("See you there");
    expect(body.className).not.toContain("line-clamp");
    expect(body.className).not.toContain("truncate");
  });

  it("lists everything, or the unread only, and marks all as read", async () => {
    renderPage();

    expect(await screen.findByText("Chess Club is approved")).toBeTruthy();
    expect(screen.getByText("Unread:")).toBeTruthy();                                   // screen readers hear which
    fireEvent.click(screen.getByRole("button", { name: "Unread (1)" }));
    await waitFor(() => expect(screen.queryByText("Chess Club is approved")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/notifications/read-all"));
  });

  it("offers Mark all as read only while something is unread (#712)", async () => {
    renderPage(0);

    expect(await screen.findByText("Chess Club is approved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();
  });

  it("answers a group's invitation right on its notice (#1203, #349)", async () => {
    const invited = { id: "n3", type: "GROUP_INVITED", title: "Ana wants to add you back to Study 02.", link: "/messages?invite=i1", read: false, createdAt: new Date().toISOString() };
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/notifications/unread-count" ? { count: 1 }
        : path === "/api/conversations/invites" ? [{ id: "i1", conversationId: "c9", title: "Study 02", invitedBy: { displayName: "Ana" } }]
        : { items: [invited], nextCursor: null },
    })) as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "c9" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><NotificationsPage /></TestRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "No thanks" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations/invites/{inviteId}/decline", expect.objectContaining({ params: { path: { inviteId: "i1" } } })));
  });
});
