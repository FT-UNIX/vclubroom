import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { CommunityPostCard } from "./CommunityPostCard";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/features/media", () => ({ MediaView: () => null, MediaPicker: () => null }));

const ana = { id: "u1", login: "ana", displayName: "Ana" };
const rui = { id: "u2", login: "rui", displayName: "Rui" };
const original = { id: "p1", author: ana, body: "My new project", media: [], replyCount: 0, createdAt: "2026-12-03T10:00:00Z",
  deleted: false, mine: false, repostCount: 1, repostedByMe: false };

function renderCard(post: object) {
  vi.mocked(api.GET).mockResolvedValue({ data: { moderator: false } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><ul><CommunityPostCard post={post} /></ul></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Reposts and quotes (E32-S08)", () => {
  it("shows a repost as the original under who reposted it, and reposts it", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    renderCard({ id: "r1", author: rui, body: "", repostOf: original, deleted: false });
    expect(screen.getByText(/reposted/).textContent).toContain("Rui");
    expect(screen.getByText("My new project")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Repost (1)" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/community/posts/{postId}/repost", { params: { path: { postId: "p1" } } }));
  });

  it("embeds a quoted post, or says it isn't available (#1482)", () => {
    renderCard({ ...original, id: "q1", author: rui, body: "Look at this!", quoteOf: original });
    expect(screen.getByRole("link", { name: /My new project/ }).getAttribute("href")).toBe("/community/posts/p1");
    cleanup();
    renderCard({ ...original, id: "q2", author: rui, body: "Look!", quoteOf: { id: "p9", deleted: true } });
    expect(screen.getByText("This post isn't available.")).toBeTruthy();
    cleanup();
    renderCard({ ...original, id: "q3", author: rui, body: "Look!", quoteOf: { ...original, id: "p8", body: null } as never });   // removed by a moderator
    expect(screen.getByText("This post isn't available.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ana/ })).toBeNull();
  });

  it("quotes a post from its card", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "q3" } } as never);
    renderCard(original);
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "So good" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Quote" })[1]);                       // the composer's, after the card's
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts", { body: { body: "So good", mediaIds: [], quoteOf: "p1" } }));
  });
});
