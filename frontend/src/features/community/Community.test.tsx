import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { CommunityTab } from "./CommunityTab";
import { CommunityThreadPage } from "./CommunityThreadPage";
import { CommunityTopicsPage } from "./CommunityTopicsPage";
import { choose, optionsOf } from "@/shared/ui/selectTesting";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/media", () => ({ MediaPicker: () => null, MediaView: () => null, useChatAttachments: () => ({ button: null, tray: null, clear: () => {} }) }));

const topics = [
  { id: "t1", slug: "general", name: "General", description: "Talk about anything" },
  { id: "t2", slug: "help", name: "Help", description: "Ask away" },
];
const ana = { id: "u1", login: "ana", displayName: "Ana" };
const post = { id: "p1", topic: topics[1], author: ana, body: "How do I join a club?", media: [], replyCount: 2,
  createdAt: "2026-12-02T10:00:00Z", deleted: false, mine: false };

function renderAt(path: string, element: React.ReactNode, route = path) {
  let router: TestRouterHandle | undefined;
  render(<QueryClientProvider client={new QueryClient()}>
    <TestRouter url={path} path={route} onReady={(r) => { router = r; }}>{element}</TestRouter>
  </QueryClientProvider>);
  return { location: () => router!.location() };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CommunityTab (E32-S01)", () => {
  it("opens a linked room, and says when a linked room isn't there (#1080)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/community/topics" ? topics
      : path === "/api/me/blocks" ? [] : { items: [], nextBefore: null } })) as never);
    renderAt(`/community?room=${topics[1]!.slug}&message=7`, <CommunityTab />, "/community");
    expect((await screen.findAllByLabelText("Help room", {}, { timeout: 3000 })).length).toBeGreaterThan(0);   // the room, in Chat
    cleanup();
    const gone = renderAt("/community?room=gone&message=7", <CommunityTab />, "/community");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This message isn't available."));
    // L: the link leaves the address once used, so a reload or Back doesn't say it again
    await waitFor(() => expect(gone.location().search).toBe(""));
  });

  it("drops a room link without a message from the address once the room is open (#1080)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/community/topics" ? topics
      : path === "/api/me/blocks" ? [] : { items: [], nextBefore: null } })) as never);
    const page = renderAt(`/community?room=${topics[1]!.slug}`, <CommunityTab />, "/community");
    expect((await screen.findAllByLabelText("Help room", {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    await waitFor(() => expect(page.location().search).toBe(""));
    expect(screen.getAllByLabelText("Help room").length).toBeGreaterThan(0);                 // still in the room
  });

  it("lists everyone's posts, filters by topic, and posts in the chosen topic", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init?: { params?: { query?: { topic?: string } } }) =>
      Promise.resolve({ data: path === "/api/community/topics" ? topics
        : { items: init?.params?.query?.topic === "general" ? [] : [post], nextBefore: null } })) as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "p2" } } as never);
    renderAt("/feed", <CommunityTab />);

    const list = await screen.findByRole("list", { name: "Community posts" });
    expect(within(list).getByText("How do I join a club?")).toBeTruthy();
    expect(within(list).getByRole("link", { name: "Replies: 2" }).getAttribute("href")).toBe("/community/posts/p1");

    // CF2-1 (#1209): the composer keeps the rules in reach
    expect(screen.getAllByRole("link", { name: "Community rules" })[0]!.getAttribute("href")).toBe("/rules");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "Hello everyone" } });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));                  // IV6-1 (#1384): pressable, says what's missing
    expect(screen.getByText("Choose a topic.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
    await choose(screen.getByRole("combobox", { name: "Topic" }), "General");
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts",
      { body: { body: "Hello everyone", mediaIds: [], topicId: "t1" } }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Posted."));            // CG-1 (#1096): with Following on, it's not in the feed

    fireEvent.click(screen.getByRole("button", { name: "General" }));
    expect(await screen.findByText("No posts yet.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Topic" })).toBeNull();                              // the topic is the filter
    expect(screen.getByText("Talk about anything")).toBeTruthy();
  });

  it("shows my new post at once and keeps others' new posts behind \"N new posts\" (CH-1, #1505)", async () => {
    const later = { ...post, id: "p9", body: "Anyone up for chess?", createdAt: "2026-12-02T12:00:00Z" };
    let first = [post];
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/community/topics" ? topics
      : { items: first, nextBefore: null } })) as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { ...post, id: "p2", body: "Hello everyone", topic: topics[0], mine: true,
      createdAt: "2026-12-02T11:00:00Z" } } as never);
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><TestRouter url="/feed"><CommunityTab /></TestRouter></QueryClientProvider>);
    const list = await screen.findByRole("list", { name: "Community posts" });
    expect(screen.getByText("You're all caught up.")).toBeTruthy();                   // CH-3: the last page is in
    const lists = () => (vi.mocked(api.GET).mock.calls as unknown as [string][]).filter(([path]) => path === "/api/community/posts").length;
    const asked = lists();

    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "Hello everyone" } });
    await choose(screen.getByRole("combobox", { name: "Topic" }), "General");
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(await within(list).findByText("Hello everyone")).toBeTruthy();             // mine: at once, on top
    expect(lists()).toBe(asked);                                                      // without reading the list again

    first = [later, post];                                                            // someone else posted meanwhile
    await client.refetchQueries({ queryKey: ["community", "peek"] });
    const shownNew = await screen.findByRole("button", { name: "1 new post" });
    expect(within(list).queryByText("Anyone up for chess?")).toBeNull();               // it waits
    fireEvent.click(shownNew);
    expect(await screen.findByText("Anyone up for chess?")).toBeTruthy();
  });

  it("gives a room on a phone one row: the topic opens a sheet of topics and People (E58-S05)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({ data: path === "/api/community/topics" ? topics
        : path.endsWith("/messages") || path === "/api/community/posts" ? { items: [], nextBefore: null } : path === "/api/me/blocks" ? [] : {} })) as never);
    renderAt("/feed", <CommunityTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Help" }));
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    const change = await screen.findByRole("button", { name: /change topic/ });
    expect(change.closest(".sm\\:hidden")).toBeTruthy();                                       // phones only
    fireEvent.click(change);
    const sheet = await screen.findByRole("dialog", { name: "Topics" });
    expect(within(sheet).getByRole("button", { name: "Help" }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(within(sheet).getByRole("button", { name: "General" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Topics" })).toBeNull());
    expect((await screen.findByRole("button", { name: /change topic/ })).textContent).toContain("General");   // still in chat

    fireEvent.click(screen.getByRole("button", { name: /change topic/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Topics" })).getByRole("button", { name: "Everything" }));
    expect(await screen.findByText("No posts yet.")).toBeTruthy();                                // every topic: the posts
  });

  it("counts down near 500 characters and refuses more", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({ data: path === "/api/community/topics" ? topics
        : path.endsWith("/messages") || path === "/api/community/posts" ? { items: [], nextBefore: null } : path === "/api/me/blocks" ? [] : {} })) as never);
    renderAt("/feed", <CommunityTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Help" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "x".repeat(501) } });
    expect(screen.getByText("-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(screen.getByText("Use 500 characters or fewer.")).toBeTruthy();
  });

  it("an archived topic is read-only: no composer there, and not offered from the others (#1096)", async () => {
    const withArchived = [topics[0], { ...topics[1], archived: true }];
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({ data: path === "/api/community/topics" ? withArchived : { items: [], nextBefore: null } })) as never);
    renderAt("/feed", <CommunityTab />);
    const offered = await optionsOf(await screen.findByRole("combobox", { name: "Topic" }));
    expect(offered.some((label) => label?.includes("General"))).toBe(true);    // all topics: the composer offers General only
    expect(offered.some((label) => label?.includes("Help"))).toBe(false);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(await screen.findByText("This topic is archived, so it takes no new posts or reactions.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a post" })).toBeNull();
  });
});

describe("CommunityThreadPage (E32-S01)", () => {
  it("the author edits their post in place, and it shows as edited (#1096)", async () => {
    const mine = { ...post, mine: true, body: "First words" };
    vi.mocked(api.GET).mockResolvedValue({ data: { post: mine, replies: [] } } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: { ...mine, body: "Better words", editedAt: "2026-12-02T10:05:00Z" } } as never);
    renderAt("/community/posts/p1", <CommunityThreadPage />, "/community/posts/:postId");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const box = screen.getByRole("textbox", { name: "Edit your post" });
    expect((box as HTMLTextAreaElement).value).toBe("First words");
    vi.mocked(api.GET).mockResolvedValue({ data: { post: { ...mine, body: "Better words", editedAt: "2026-12-02T10:05:00Z" }, replies: [] } } as never);
    fireEvent.change(box, { target: { value: "Better words" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/community/posts/{postId}", { params: { path: { postId: "p1" } }, body: { body: "Better words" } }));
    expect(await screen.findByText("Better words")).toBeTruthy();
    expect(screen.getByText("(edited)")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Edit your post" })).toBeNull();
    await waitFor(() => expect(document.activeElement?.tagName).toBe("LI"));            // 1096-2: saved, focus on the post
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit your post" }), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" })));   // Esc: the pencil
  });

  it("an archived topic's thread takes no replies, and its posts no edits (#1096)", async () => {
    const archived = { ...post, mine: true, topic: { ...topics[1], archived: true } };
    vi.mocked(api.GET).mockResolvedValue({ data: { post: archived, replies: [] } } as never);
    renderAt("/community/posts/p1", <CommunityThreadPage />, "/community/posts/:postId");
    expect(await screen.findByText("This topic is archived, so it takes no new replies.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("shows the post, its replies, and replies in the thread", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { post, replies: [
      { id: "r1", rootId: "p1", author: { id: "u2", login: "rui", displayName: "Rui" }, body: "Press Join.", media: [], mine: true, deleted: false },
      { id: "r2", rootId: "p1", deleted: true },
    ] } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "r3" } } as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderAt("/community/posts/p1", <CommunityThreadPage />, "/community/posts/:postId");

    const replies = await screen.findByRole("list", { name: "Replies" });
    expect(within(replies).getByText("Press Join.")).toBeTruthy();
    expect(within(replies).getByText("This was deleted.")).toBeTruthy();
    fireEvent.click(within(replies).getByRole("button", { name: "Delete" }));
    expect(within(replies).queryByText("Press Join.")).toBeNull();                              // gone at once, with Undo
    lastUndoToast(toast).expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/community/posts/{postId}", { params: { path: { postId: "r1" } } }));

    fireEvent.change(screen.getByRole("textbox", { name: "Write a reply" }), { target: { value: "Thanks!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/posts", { body: { body: "Thanks!", mediaIds: [], replyTo: "p1" } }));
    expect(toast).not.toHaveBeenCalledWith("Posted.");                             // a reply shows in its thread
  });

  it("a deleted or removed first post keeps its thread and replies, with no reply box (PT-20, #1096)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { post: { ...post, deleted: true, body: undefined }, replies: [
      { id: "r1", rootId: "p1", author: { id: "u2", login: "rui", displayName: "Rui" }, body: "Press Join.", media: [], mine: false, deleted: false },
    ] } } as never);
    renderAt("/community/posts/p1", <CommunityThreadPage />, "/community/posts/:postId");
    const replies = await screen.findByRole("list", { name: "Replies" });
    expect(within(replies).getByText("Press Join.")).toBeTruthy();
    expect(screen.getByText("This was deleted.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a reply" })).toBeNull();   // the server refuses replies there
    expect(screen.getByText("This post isn't available, so its thread takes no new replies.")).toBeTruthy();   // 1096-1, in its place
  });

  it("collapses a reply from someone I blocked to a line with Show (CP-3, #1096)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/blocks"
      ? [{ person: { id: "u9", login: "pest", displayName: "Pest" } }]
      : { post, replies: [{ id: "r1", rootId: "p1", author: { id: "u9", login: "pest", displayName: "Pest" }, body: "Rude reply", media: [], mine: false, deleted: false }] } })) as never);
    renderAt("/community/posts/p1", <CommunityThreadPage />, "/community/posts/:postId");
    const replies = await screen.findByRole("list", { name: "Replies" });
    expect(await within(replies).findByText("A reply from someone you blocked.")).toBeTruthy();
    expect(within(replies).queryByText("Rude reply")).toBeNull();
    fireEvent.click(within(replies).getByRole("button", { name: "Show" }));
    expect(within(replies).getByText("Rude reply")).toBeTruthy();
  });

  it("says so when the post is gone", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404, code: "COMMUNITY_POST_NOT_FOUND" }));
    renderAt("/community/posts/x", <CommunityThreadPage />, "/community/posts/:postId");
    expect(await screen.findByText("This post isn't available.")).toBeTruthy();          // R3A-1: never "not found"
    expect(screen.getByRole("link", { name: "Back to Community" }).getAttribute("href")).toBe("/community");
  });
});

describe("CommunityTopicsPage (E32-S01)", () => {
  it("adds and archives topics", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ ...topics[0], position: 0, archived: false }] } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: {} } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: {} } as never);
    renderAt("/admin/community", <CommunityTopicsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/admin/community/topics/{topicId}",
      { params: { path: { topicId: "t1" } }, body: { archived: true } }));
    fireEvent.change(screen.getByRole("textbox", { name: "New topic's name" }), { target: { value: "Games" } });
    fireEvent.click(screen.getByRole("button", { name: "Add topic" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/community/topics", { body: { name: "Games", description: "" } }));
  });
});
