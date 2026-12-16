import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ChannelFeed, type FeedChannel } from "./ChannelFeed";
import { resetWaitingPosts } from "./api";
import { toast } from "sonner";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));
// The live connection is replaced by a record of who listens where, so the test can play a push.
const live = vi.hoisted(() => ({ handlers: new Map<string, (envelope: { type: string; payload: unknown }) => void>(),
  resyncs: new Map<string, () => void>() }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (envelope: { type: string; payload: unknown }) => void, options?: { resync?: () => void }) => {
    if (destination) live.handlers.set(destination, handler);
    if (destination && options?.resync) live.resyncs.set(destination, options.resync);
  },
}));

const post = (n: number) => ({ id: `p${n}`, body: `Post ${n}`, author: { displayName: "Ada" }, createdAt: new Date().toISOString(), commentCount: 0 });

/** Two pages: the first (no cursor) has posts 3 and 2 and points to the second, which has post 1. */
function backend() {
  vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query: { cursor?: string } } }) =>
    Promise.resolve({ data: path === "/api/reactions" ? [] : init.params.query.cursor
        ? { items: [post(1)], nextCursor: null }
        : { items: [post(3), post(2)], nextCursor: "c2" } })) as never);
}

/** The query of the n-th request for posts (the cards also ask for the reaction set). */
const queryOf = (n: number) => ((vi.mocked(api.GET).mock.calls as unknown as [string, { params: { query: Record<string, unknown> } }][])
  .filter(([path]) => path === "/api/channels/{channelId}/posts")[n]?.[1])?.params.query;

function renderFeed(channel: FeedChannel, url = "/c/chess/s/general/posts") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/c/:slug/s/:space/:channel"><ChannelFeed channel={channel} /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  resetWaitingPosts();
  resetWaitingPosts();
  cleanup();
  vi.clearAllMocks();
});

describe("ChannelFeed", () => {
  it("shows the newest posts, then older ones on request, and the composer to writers", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });

    expect(await screen.findByText("Post 3")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Write a post" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show older posts" }));
    expect(await screen.findByText("Post 1")).toBeTruthy();
    expect(queryOf(1)).toMatchObject({ cursor: "c2", limit: 20 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show older posts" })).toBeNull());
    expect(screen.getByText("You're all caught up.")).toBeTruthy();                       // CH-3 (#1505, PT-18)
  });

  it("has no composer for readers", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: false, currentEra: 1 });

    expect(await screen.findByText("Post 3")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a post" })).toBeNull();
    // FM-2 (#1455): it says why, where the composer would be
    expect(screen.getByText("You can read this channel, but only some members can post here.")).toBeTruthy();
  });

  it("says an archived channel was archived, and nothing to writers (FM-2)", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: false, archived: true, currentEra: 1 });
    expect(await screen.findByText("This channel was archived.")).toBeTruthy();
    cleanup();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });
    expect(await screen.findByText("Post 3")).toBeTruthy();
    expect(screen.queryByText(/only some members can post|was archived/)).toBeNull();
  });

  it("shows an earlier era read-only, with a way back", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 2 }, "/c/chess/s/general/posts?era=1");

    expect(await screen.findByText("Era 1: read-only history.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a post" })).toBeNull();
    expect(queryOf(0)).toMatchObject({ era: 1 });
    expect(screen.getByRole("link", { name: "Back to era 2" })).toBeTruthy();
  });

  it("follows the channel live: new posts, comment counts and reactions", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });
    expect(await screen.findByText("Post 3")).toBeTruthy();
    const push = (type: string, payload: unknown) => act(() => live.handlers.get("/topic/channels/ch1/posts")?.({ type, payload }));

    // CH-1 (#1505): someone's new post waits behind "1 new post"; nothing reloads or moves until it's asked for
    const before = vi.mocked(api.GET).mock.calls.length;
    push("post.created", { postId: "p4" });
    const shownNew = await screen.findByRole("button", { name: "1 new post" });
    expect(vi.mocked(api.GET).mock.calls.length).toBe(before);
    fireEvent.click(shownNew);
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.length).toBeGreaterThan(before));   // asked for: it loads
    await waitFor(() => expect(screen.queryByRole("button", { name: /new post/ })).toBeNull());
    push("comment.created", { postId: "p3", commentId: "c9", commentCount: 4 });
    expect(await screen.findByRole("button", { name: "4 comments" })).toBeTruthy();
    push("comment.created", { postId: "p3", commentId: "c9", commentCount: 4 });              // a repeat changes nothing
    expect(screen.getByRole("button", { name: "4 comments" })).toBeTruthy();
  });

  it("invites the first post in an empty channel", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/channels/{channelId}/posts/pinned" ? [] : { items: [], nextCursor: null },
    })) as never);
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });

    expect(await screen.findByText("Be the first to share something.")).toBeTruthy();
  });

  it("opens at a notification's post, loading older pages to reach it, highlighted and focused (#981)", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: false, currentEra: 1 }, "/c/chess/s/general/posts?post=p1");
    await waitFor(() => expect(document.activeElement?.id).toBe("post-p1"));   // post 1 is on the second page
    expect(document.getElementById("post-p1")!.hasAttribute("data-jump-target")).toBe(true);
    expect(queryOf(1)).toMatchObject({ cursor: "c2" });
  });

  it("opens a post's comments at the comment a notification is about (#981)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query: { cursor?: string } } }) =>
      Promise.resolve({ data: path === "/api/reactions" ? []
        : path === "/api/posts/{postId}/comments"
          ? { items: [{ id: "k1", postId: "p3", body: "First", author: { displayName: "Bob" } }, { id: "k2", postId: "p3", body: "Second", author: { displayName: "Eve" } }], nextCursor: null }
          : init.params.query.cursor ? { items: [post(1)], nextCursor: null } : { items: [post(3), post(2)], nextCursor: "c2" } })) as never);
    renderFeed({ id: "ch1", canWrite: false, currentEra: 1 }, "/c/chess/s/general/posts?post=p3&comment=k2");
    await waitFor(() => expect(document.activeElement?.id).toBe("comment-k2"));
    expect(screen.getByText("Second")).toBeTruthy();
    expect(document.getElementById("comment-k2")!.hasAttribute("data-jump-target")).toBe(true);
    // KB-1: the focused comment is an article named by its author (and time), so a screen reader says whose it is
    expect(document.activeElement?.getAttribute("role")).toBe("article");
    expect(screen.getByRole("article", { name: /^Eve/ }).id).toBe("comment-k2");
  });

  it("says a comment from a notification isn't available when it's gone (NM-1, #981)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query: { cursor?: string } } }) =>
      Promise.resolve({ data: path === "/api/reactions" ? []
        : path === "/api/posts/{postId}/comments" ? { items: [{ id: "k1", postId: "p3", body: "First", author: { displayName: "Bob" } }], nextCursor: null }
          : init.params.query.cursor ? { items: [post(1)], nextCursor: null } : { items: [post(3), post(2)], nextCursor: "c2" } })) as never);
    renderFeed({ id: "ch1", canWrite: false, currentEra: 1 }, "/c/chess/s/general/posts?post=p3&comment=gone");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This comment isn't available."));
  });

  it("says a post from a notification isn't available when it's gone (P981-1)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({ data: path === "/api/reactions" || path.includes("pinned") ? [] : { items: [post(2)], nextCursor: null } })) as never);
    renderFeed({ id: "ch1", canWrite: false, currentEra: 1 }, "/c/chess/s/general/posts?post=gone");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This post isn't available."));
  });

  it("takes a deleted post out where it was, moving focus on and saying so, without reloading (CH-1, #1505)", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });
    expect(await screen.findByText("Post 3")).toBeTruthy();
    const card = document.getElementById("post-p3")!;
    card.setAttribute("tabindex", "-1");
    card.focus();
    const before = vi.mocked(api.GET).mock.calls.length;
    act(() => live.handlers.get("/topic/channels/ch1/posts")?.({ type: "post.deleted", payload: { postId: "p3" } }));
    await waitFor(() => expect(screen.queryByText("Post 3")).toBeNull());
    expect(vi.mocked(api.GET).mock.calls.length).toBe(before);
    expect(await screen.findByText("That post isn't available.")).toBeTruthy();       // a polite status, not a toast
    expect(toast).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement?.id).toMatch(/^post-/));
  });

  it("puts an edit where the post is, reading only that post again (CH-1, #1505)", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });
    expect(await screen.findByText("Post 3")).toBeTruthy();
    const lists = () => (vi.mocked(api.GET).mock.calls as unknown as [string][]).filter(([path]) => path === "/api/channels/{channelId}/posts").length;
    const before = lists();
    vi.mocked(api.GET).mockImplementationOnce((async () => ({ data: { ...post(3), body: "Post 3, edited" } })) as never);
    act(() => live.handlers.get("/topic/channels/ch1/posts")?.({ type: "post.updated", payload: { postId: "p3" } }));
    expect(await screen.findByText("Post 3, edited")).toBeTruthy();
    expect(vi.mocked(api.GET)).toHaveBeenCalledWith("/api/posts/{postId}", { params: { path: { postId: "p3" } } });
    expect(lists()).toBe(before);                                                     // the pages weren't read again
  });

  it("after a gap, keeps a newer post behind the button instead of pulling it in (CH-1, #1505)", async () => {
    backend();
    renderFeed({ id: "ch1", canWrite: true, currentEra: 1 });
    expect(await screen.findByText("Post 3")).toBeTruthy();
    const later = { ...post(5), createdAt: new Date(Date.now() + 60_000).toISOString() };
    vi.mocked(api.GET).mockImplementationOnce((async () => ({ data: { items: [later, post(3), post(2)], nextCursor: "c2" } })) as never);
    await act(async () => { live.resyncs.get("/topic/channels/ch1/posts")?.(); await new Promise((done) => setTimeout(done, 0)); });
    expect(await screen.findByRole("button", { name: "1 new post" })).toBeTruthy();
    expect(screen.queryByText("Post 5")).toBeNull();
  });
});
