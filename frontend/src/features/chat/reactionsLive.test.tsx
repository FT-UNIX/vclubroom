import { type InfiniteData, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { chatKeys, type ChatMessage, REACTIONS_WINDOW_MS, useChatLive, useReactToChatMessage } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
const handlers = new Map<string, (envelope: { type: string; payload: unknown }) => void>();
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (envelope: { type: string; payload: unknown }) => void) => {
    if (destination) handlers.set(destination, handler);
  },
}));

type Page = { items: ChatMessage[] };
const held: ChatMessage = { id: 7, body: "hello", reactionCounts: { "🎉": 2 }, myReactions: ["🎉"], createdAt: "2026-12-16T10:00:00Z" };

function setUp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData<InfiniteData<Page>>(chatKeys.messages("ch1", null), { pages: [{ items: [held] }], pageParams: [undefined] });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hooks = renderHook(() => { useChatLive("ch1"); return useReactToChatMessage("ch1"); }, { wrapper });
  const push = (type: string, payload: unknown) => act(() => handlers.get("/topic/channels/ch1/messages")?.({ type, payload }));
  const shown = (id: number) => client.getQueryData<InfiniteData<Page>>(chatKeys.messages("ch1", null))?.pages
    .flatMap((page) => page.items).find((m) => m.id === id);
  return { push, shown, react: hooks.result };
}

afterEach(() => { vi.clearAllMocks(); handlers.clear(); });

describe("club chat reactions, per reader (#1688)", () => {
  it("a new message's push has no reaction keys: it starts with none", () => {
    const { push, shown } = setUp();
    push("message.created", { id: 8, body: "new", createdAt: "2026-12-16T10:01:00Z" });
    expect(shown(8)).toMatchObject({ reactionCounts: {}, myReactions: [] });
  });

  it("an edit or a deletion keeps the reactions held, my own pressed chip included", () => {
    const { push, shown } = setUp();
    push("message.updated", { id: 7, body: "hello, edited", edited: true, createdAt: held.createdAt });
    expect(shown(7)).toMatchObject({ body: "hello, edited", reactionCounts: { "🎉": 2 }, myReactions: ["🎉"] });   // 68-3
    push("message.deleted", { id: 7, body: null, deleted: true, createdAt: held.createdAt });
    expect(shown(7)).toMatchObject({ deleted: true, reactionCounts: { "🎉": 2 }, myReactions: ["🎉"] });
  });

  it("the old shape (an older server's push still carrying the sender's reactions) never replaces mine", () => {
    const { push, shown } = setUp();
    push("message.updated", { ...held, body: "edited", reactionCounts: { "👍": 1 }, myReactions: ["👍"] });
    expect(shown(7)).toMatchObject({ body: "edited", reactionCounts: { "🎉": 2 }, myReactions: ["🎉"] });
    push("message.created", { id: 9, body: "x", reactionCounts: { "👍": 1 }, myReactions: ["👍"] });
    expect(shown(9)).toMatchObject({ reactionCounts: {}, myReactions: [] });
  });

  it("message.reactions asks for the message as me, and takes its counts and mine from the answer", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...held, reactionCounts: { "🎉": 3, "👍": 1 }, myReactions: ["🎉"] } } as never);
    const { push, shown } = setUp();
    push("message.reactions", { id: 7, channelId: "ch1" });
    await waitFor(() => expect(shown(7)?.reactionCounts).toEqual({ "🎉": 3, "👍": 1 }));
    expect(api.GET).toHaveBeenCalledWith("/api/messages/{messageId}", { params: { path: { messageId: 7 } } });
    expect(shown(7)?.myReactions).toEqual(["🎉"]);
  });

  it("a 404 (gone, or no longer readable) leaves the message as it is; another channel's push is ignored", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404, code: "MESSAGE_NOT_FOUND" } as never));
    const { push, shown } = setUp();
    push("message.reactions", { id: 7, channelId: "ch1" });
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));
    expect(shown(7)).toMatchObject({ reactionCounts: { "🎉": 2 }, myReactions: ["🎉"] });
    push("message.reactions", { id: 7, channelId: "ch2" });
    expect(api.GET).toHaveBeenCalledTimes(1);
  });

  it("my own reaction's answer stands over a refetch asked before it", async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(api.GET).mockReturnValue(new Promise((done) => { answer = done; }) as never);   // the refetch, slow
    vi.mocked(api.DELETE).mockResolvedValue({ data: { ...held, reactionCounts: { "🎉": 1 }, myReactions: [] } } as never);
    const { push, shown, react } = setUp();
    push("message.reactions", { id: 7, channelId: "ch1" });                    // someone's reaction; asked as me
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(1));             // the ask is out (after its window)
    await act(async () => { await react.current.mutateAsync({ messageId: 7, emoji: "🎉", add: false }); });
    expect(shown(7)).toMatchObject({ reactionCounts: { "🎉": 1 }, myReactions: [] });
    await act(async () => { answer({ data: { ...held, reactionCounts: { "🎉": 2 }, myReactions: ["🎉"] } }); });
    expect(shown(7)).toMatchObject({ reactionCounts: { "🎉": 1 }, myReactions: [] });   // the older view is dropped
  });

  const pause = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));

  it("a burst of reactions on one message makes one ask, at the end of its 300 ms window, then a new window (1688-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...held, reactionCounts: { "🎉": 5 }, myReactions: ["🎉"] } } as never);
    const { push, shown } = setUp();
    for (let i = 0; i < 5; i++) push("message.reactions", { id: 7, channelId: "ch1" });
    expect(api.GET).not.toHaveBeenCalled();                                    // not yet: the window is open
    await pause(REACTIONS_WINDOW_MS + 100);
    expect(api.GET).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(shown(7)?.reactionCounts).toEqual({ "🎉": 5 }));
    push("message.reactions", { id: 7, channelId: "ch1" });                    // later: a window of its own
    await pause(REACTIONS_WINDOW_MS + 100);
    expect(api.GET).toHaveBeenCalledTimes(2);
  });

  it("a message that isn't in any loaded page isn't asked for (1688-2)", async () => {
    const { push } = setUp();
    push("message.reactions", { id: 99, channelId: "ch1" });                   // scrolled far back, never loaded
    await pause(REACTIONS_WINDOW_MS + 100);
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("when two asks overlap, the later one's answer wins, whichever arrives last (1688-1)", async () => {
    const answers: ((value: unknown) => void)[] = [];
    vi.mocked(api.GET).mockImplementation((() => new Promise((done) => { answers.push(done); })) as never);
    const { push, shown } = setUp();
    push("message.reactions", { id: 7, channelId: "ch1" });
    await waitFor(() => expect(answers).toHaveLength(1));
    push("message.reactions", { id: 7, channelId: "ch1" });
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => { answers[1]!({ data: { ...held, reactionCounts: { "🎉": 4 }, myReactions: ["🎉"] } }); });
    await act(async () => { answers[0]!({ data: { ...held, reactionCounts: { "🎉": 3 }, myReactions: ["🎉"] } }); });   // older, late
    expect(shown(7)?.reactionCounts).toEqual({ "🎉": 4 });
  });
});
