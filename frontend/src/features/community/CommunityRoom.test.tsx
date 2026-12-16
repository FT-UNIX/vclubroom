import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import type { RealtimeEnvelope } from "@/shared/realtime/RealtimeProvider";
import { CommunityRoom } from "./CommunityRoom";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "me" } }) }));
vi.mock("@/features/profiles", () => ({
  useBlocks: () => ({ data: [{ person: { id: "pest" } }] }),
  useBlockedIds: () => new Set(["pest"]),                       // ChatThread hides blocked people from the announcer
  BlockedContent: ({ children }: { children: ReactNode }) => children,
}));
// every subscription by destination; `handler` is the room's own topic
const live = vi.hoisted(() => ({ by: new Map<string, (e: RealtimeEnvelope<unknown>) => void>(),
  get handler() { return this.by.get("/topic/community/t1/messages"); } }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (e: RealtimeEnvelope<unknown>) => void) => { if (destination) live.by.set(destination, handler); },
}));

const topic = { id: "t1", slug: "help", name: "Help" };
const author = (id: string, name: string) => ({ id, login: id, displayName: name });

afterEach(() => {
  live.by.clear();
  cleanup();
  vi.clearAllMocks();
});

function renderRoom() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><CommunityRoom topic={topic} /></TestRouter></QueryClientProvider>);
}

describe("CommunityRoom (E32-S02)", () => {
  it("a history that failed to load says so with Retry, not \"No messages yet\", and has no composer (#1136, EO-21)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("Something went wrong on our side."));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><CommunityRoom topic={topic} /></TestRouter></QueryClientProvider>);
    expect(await screen.findByRole("button", { name: /Try again|Retry/ })).toBeTruthy();
    expect(screen.queryByText(/No messages yet/)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows the history, adds live messages, hides people I blocked, and sends", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [
      { id: 1, author: author("ana", "Ana"), body: "Hi all", createdAt: "2026-12-03T10:00:00Z" },
      { id: 2, author: author("me", "Me"), body: "Hello Ana", createdAt: "2026-12-03T10:01:00Z" },
    ], nextBefore: null } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { id: 5, author: author("me", "Me"), body: "Anyone?", createdAt: "2026-12-03T10:05:00Z" } } as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderRoom();

    const log = (await screen.findAllByLabelText("Help room"))[0]!;
    expect(await within(log).findByText("Hi all")).toBeTruthy();
    expect([...live.by.keys()]).toEqual(["/topic/community/t1/messages", "/user/queue/community"]);

    act(() => {
      live.handler?.({ type: "message.created", payload: { id: 3, author: author("rui", "Rui"), body: "Live one" }, sentAt: "" });
      live.handler?.({ type: "message.created", payload: { id: 4, author: author("pest", "Pest"), body: "Spam" }, sentAt: "" });
      live.handler?.({ type: "message.deleted", payload: { id: 1, author: author("ana", "Ana"), deleted: true }, sentAt: "" });
    });
    expect(within(log).getByText("Live one")).toBeTruthy();
    expect(within(log).queryByText("Spam")).toBeNull();                                      // I blocked them
    expect(within(log).queryByText("Hi all")).toBeNull();
    expect(within(log).queryByText("This message was deleted.")).toBeNull();                 // DA-1: no trace

    expect(within(log).getAllByRole("toolbar")).toHaveLength(2);                             // E58-S03: not the deleted one
    fireEvent.click(within(within(log).getByRole("toolbar", { name: /^Actions for message from you/ })).getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: "Report…" })).toBeNull();                   // not on my own
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    lastUndoToast(toast).expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/community/messages/{messageId}", { params: { path: { messageId: 2 } } }));

    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Anyone?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/topics/{slug}/messages",
      { params: { path: { slug: "help" } }, body: { body: "Anyone?", mediaIds: [], clientNonce: expect.any(String) } }));
    expect(await within(log).findByText("Anyone?")).toBeTruthy();
  });

  it("takes new and edited messages from my own queue, for this room only, once each (#1255)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [
      { id: 1, author: author("ana", "Ana"), body: "Hi all", createdAt: "2026-12-03T10:00:00Z" },
    ], nextBefore: null } } as never);
    renderRoom();
    const log = (await screen.findAllByLabelText("Help room"))[0]!;
    expect(await within(log).findByText("Hi all")).toBeTruthy();
    const mine = live.by.get("/user/queue/community")!;
    const fresh = { id: 6, author: author("rui", "Rui"), body: "From my queue", topicId: "t1" };
    act(() => {
      mine({ type: "message.created", payload: fresh, sentAt: "" });
      live.handler?.({ type: "message.created", payload: fresh, sentAt: "" });               // during the switch, both
      mine({ type: "message.created", payload: { id: 7, author: author("rui", "Rui"), body: "Another room", topicId: "t2" }, sentAt: "" });
      mine({ type: "message.updated", payload: { id: 1, author: author("ana", "Ana"), body: "Hi all (edited)", topicId: "t1" }, sentAt: "" });
    });
    expect(within(log).getAllByText("From my queue")).toHaveLength(1);
    expect(within(log).queryByText("Another room")).toBeNull();
    expect(within(log).getByText("Hi all (edited)")).toBeTruthy();
  });

  it("survives browsers whose scrollIntoView returns a promise, when messages arrive and when it closes", async () => {
    const original = Element.prototype.scrollIntoView;
    const scroll = vi.fn(() => Promise.resolve());
    Element.prototype.scrollIntoView = scroll as never;
    try {
      vi.mocked(api.GET).mockResolvedValue({ data: { items: [
        { id: 1, author: author("ana", "Ana"), body: "Hi all", createdAt: "2026-12-03T10:00:00Z" },
      ], nextBefore: null } } as never);
      renderRoom();
      const log = (await screen.findAllByLabelText("Help room"))[0]!;
      expect(await within(log).findByText("Hi all")).toBeTruthy();

      act(() => {
        live.handler?.({ type: "message.created", payload: { id: 2, author: author("rui", "Rui"), body: "Live one" }, sentAt: "" });
      });
      expect(within(log).getByText("Live one")).toBeTruthy();       // E58-S02: the room scrolls its own area now
      expect(() => cleanup()).not.toThrow();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("opens at a linked message, loading older pages to reach it, highlighted and focused (#1080)", async () => {
    vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query?: { before?: number } } }) => Promise.resolve({ data:
      init?.params?.query?.before
        ? { items: [{ id: 3, author: author("ana", "Ana"), body: "Restored one", createdAt: "2026-12-03T09:00:00Z" }], nextBefore: null }
        : { items: [{ id: 8, author: author("ana", "Ana"), body: "Newer", createdAt: "2026-12-03T10:00:00Z" }], nextBefore: 8 } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CommunityRoom topic={topic} target={3} /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(document.activeElement?.id).toBe("message-3"));
    expect(document.getElementById("message-3")!.hasAttribute("data-jump-target")).toBe(true);
  });

  it("says it's loading older messages while a linked one takes over 1 s, and tells when it's reached (#1080)", async () => {
    let older!: (value: unknown) => void;
    vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query?: { before?: number } } }) => init?.params?.query?.before
      ? new Promise((resolve) => { older = resolve; })
      : Promise.resolve({ data: { items: [{ id: 8, author: author("ana", "Ana"), body: "Newer", createdAt: "2026-12-03T10:00:00Z" }], nextBefore: 8 } })) as never);
    const onArrived = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CommunityRoom topic={topic} target={3} onArrived={onArrived} /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("Loading older messages…", {}, { timeout: 2500 })).toBeTruthy();
    older({ data: { items: [{ id: 3, author: author("ana", "Ana"), body: "Restored one", createdAt: "2026-12-03T09:00:00Z" }], nextBefore: null } });
    await waitFor(() => expect(document.activeElement?.id).toBe("message-3"));
    expect(screen.queryByText("Loading older messages…")).toBeNull();
    expect(onArrived).toHaveBeenCalled();
  });

  it("says a linked message isn't available when it's gone (#1080)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [{ id: 8, author: author("ana", "Ana"), body: "Newer", createdAt: "2026-12-03T10:00:00Z" }], nextBefore: null } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><CommunityRoom topic={topic} target={3} /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(toast).toHaveBeenCalledWith("This message isn't available."));
  });
});
