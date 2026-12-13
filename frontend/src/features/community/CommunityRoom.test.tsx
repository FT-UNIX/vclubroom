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
const live: { destination: string | null; handler: ((e: RealtimeEnvelope<unknown>) => void) | null } = { destination: null, handler: null };
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (e: RealtimeEnvelope<unknown>) => void) => { live.destination = destination; live.handler = handler; },
}));

const topic = { id: "t1", slug: "help", name: "Help" };
const author = (id: string, name: string) => ({ id, login: id, displayName: name });

afterEach(() => {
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
    expect(live.destination).toBe("/topic/community/t1/messages");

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
    expect(screen.queryByRole("menuitem", { name: "Report" })).toBeNull();                   // not on my own
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    lastUndoToast(toast).expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/community/messages/{messageId}", { params: { path: { messageId: 2 } } }));

    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Anyone?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/community/topics/{slug}/messages",
      { params: { path: { slug: "help" } }, body: { body: "Anyone?", mediaIds: [], clientNonce: expect.any(String) } }));
    expect(await within(log).findByText("Anyone?")).toBeTruthy();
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
});
