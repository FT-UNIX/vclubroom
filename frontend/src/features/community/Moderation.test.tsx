import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { toast } from "sonner";
import { CommunityPostCard } from "./CommunityPostCard";
import { CommunityTopicsPage } from "./CommunityTopicsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/features/media", () => ({ MediaView: () => null }));

const post = { id: "p1", author: { id: "u1", login: "ana", displayName: "Ana" }, body: "Spam!", media: [], replyCount: 0,
  createdAt: "2026-12-03T10:00:00Z", deleted: false, mine: false };

function renderWith(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Community moderation (E32-S03)", () => {
  it("lets moderators remove someone's post; everyone can report it", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { moderator: true } } as never);
    vi.mocked(api.POST).mockResolvedValue({} as never);
    renderWith(<ul><CommunityPostCard post={post} /></ul>);
    expect(screen.getByRole("button", { name: /Report/ })).toBeTruthy();
    // MO-14 (#1080): it asks why first, then offers Undo for 10 s
    fireEvent.click(await screen.findByRole("button", { name: "Remove as moderator…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Remove Ana's post?" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: "1. Be respectful" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove post" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts/{postId}/remove",
      { params: { path: { postId: "p1" } }, body: { reason: "Rule 1: Be respectful", note: undefined } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [line, options] = vi.mocked(toast.success).mock.calls[0]! as [string, { duration: number; action: { label: string; onClick: () => void } }];
    expect(line).toBe("Post removed. The author is told.");
    expect(options.duration).toBe(10_000);
    options.action.onClick();                                                         // Undo: back without a reason
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts/{postId}/restore", { params: { path: { postId: "p1" } }, body: undefined }));
  });

  it("shows moderators who removed a post and why, and admins Restore post… with a reason (MO-14, #1080)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me" ? { id: "a1", login: "boss", admin: true } : { moderator: true } })) as never);
    vi.mocked(api.POST).mockResolvedValue({} as never);
    const removed = { ...post, hidden: true, removal: { removedBy: { id: "m1", login: "marta", displayName: "Marta Costa" },
      removedAt: "2026-12-14T15:30:00Z", reason: "Rule 1: Be respectful", note: "Repeated after a warning.", purged: false } };
    renderWith(<ul><CommunityPostCard post={removed} /></ul>);
    const banner = await screen.findByRole("note");
    expect(banner.textContent).toContain("Removed by Marta Costa on Mon 14 Dec at 15:30.");   // P620-1: at once
    await waitFor(() => expect(banner.textContent).toContain("Reason: Rule 1: Be respectful."));   // then the rest
    expect(banner.textContent).toContain("Note: “Repeated after a warning.”");
    expect(screen.queryByRole("button", { name: "Remove as moderator…" })).toBeNull();
    fireEvent.click(await within(banner).findByRole("button", { name: "Restore post…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("It shows in Community again, and Ana is told.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "Removed by mistake" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore post" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts/{postId}/restore",
      { params: { path: { postId: "p1" } }, body: { reason: "Removed by mistake" } }));
  });

  it("shows no Remove to others, and removed posts as removed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { moderator: false } } as never);
    renderWith(<ul><CommunityPostCard post={post} /><CommunityPostCard post={{ id: "p2", deleted: true, hidden: true }} /></ul>);
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/community/moderation"));
    expect(screen.queryByRole("button", { name: "Remove as moderator" })).toBeNull();
    expect(screen.getByText("Removed by a moderator.")).toBeTruthy();
  });

  it("says only when a post was removed if the remover's account is gone (MO-14, #1080)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me" ? { id: "m2", login: "mod" } : { moderator: true } })) as never);
    const removed = { ...post, hidden: true, removal: { removedBy: null, removedAt: "2026-12-14T15:30:00Z", reason: "Spam", note: null, purged: false } };
    renderWith(<ul><CommunityPostCard post={removed} /></ul>);
    const banner = await screen.findByRole("note");
    expect(banner.textContent).toContain("Removed on Mon 14 Dec at 15:30.");
    expect(banner.textContent).not.toContain("Removed by");
    await waitFor(() => expect(banner.textContent).toContain("Reason: Spam."));                 // the rest has loaded
    expect(within(banner).queryByRole("button", { name: "Restore post…" })).toBeNull();        // not an admin
  });

  it("lets admins appoint and dismiss moderators by login", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/admin/community/moderators"
      ? [{ person: { id: "u9", login: "mia", displayName: "Mia" }, appointedAt: "2026-12-03T10:00:00Z" }] : [] })) as never);
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderWith(<CommunityTopicsPage />);
    const list = await screen.findByRole("list", { name: "Moderators" });
    fireEvent.click(within(list).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/admin/community/moderators/{userId}", { params: { path: { userId: "u9" } } }));
    fireEvent.change(screen.getByRole("textbox", { name: "Login of the new moderator" }), { target: { value: "rui" } });
    fireEvent.click(screen.getByRole("button", { name: "Appoint" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/admin/community/moderators/{login}", { params: { path: { login: "rui" } } }));
  });

  it("reacts to a community post with any emoji (E32-S04)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { moderator: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ data: {} } as never);
    renderWith(<ul><CommunityPostCard post={{ ...post, reactionCounts: { "🦆": 3 }, myReactions: ["🦆"] }} /></ul>);
    fireEvent.click(screen.getByRole("button", { name: "🦆 3" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/community/posts/{postId}/reactions/{emoji}",
      { params: { path: { postId: "p1", emoji: "🦆" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    await screen.findByRole("dialog", { name: "Pick a reaction" });   // the picker loads on first open (size budget)
    fireEvent.click(screen.getByRole("button", { name: "React with 🎉" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/community/posts/{postId}/reactions/{emoji}",
      { params: { path: { postId: "p1", emoji: "🎉" } } }));
  });
});
