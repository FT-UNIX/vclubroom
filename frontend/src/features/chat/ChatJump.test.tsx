import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { ChatRoom } from "./ChatRoom";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() } }));
vi.mock("./typing", () => ({ sendChatTyping: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/features/media/uploadMedia", () => ({ uploadMedia: vi.fn(() => Promise.resolve("m-1")) }));
const live = vi.hoisted(() => ({ handlers: new Map<string, (envelope: { type: string; payload: unknown }) => void>() }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (envelope: { type: string; payload: unknown }) => void) => {
    if (destination) live.handlers.set(destination, handler);
  },
}));

const message = (id: number, extra: object = {}) => ({ id, body: `message ${id}`, clientNonce: `n${id}`, era: 1,
  author: { id: "u2", displayName: "Ada" }, createdAt: "2026-12-16T17:00:00Z", ...extra });
type Query = { before?: number; after?: number };

/** The channel's history around message 5: before 6 → 3, 4, 5; after 5 → 6, 7 (more); after 7 → 8; the newest → 7, 8. */
function backend(target: object = message(5)) {
  vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query: Query } }) => {
    const { before, after } = init?.params?.query ?? {};
    if (before === 6) return Promise.resolve({ data: { items: [message(3), message(4), target], nextBefore: 3 } });
    if (after === 5) return Promise.resolve({ data: { items: [message(6), message(7)], nextAfter: 7, nextBefore: null } });
    if (after === 7) return Promise.resolve({ data: { items: [message(8)], nextAfter: null, nextBefore: null } });
    return Promise.resolve({ data: { items: [message(7), message(8)], nextBefore: 7 } });
  }) as never);
}

function renderAt(url: string, channel: { canWrite?: boolean; currentEra?: number } = { canWrite: true, currentEra: 1 }) {
  let router: TestRouterHandle | undefined;
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TestRouter url={url} path="/lounge" onReady={(r) => { router = r; }}>
      <ChatRoom channel={{ id: "ch2", ...channel }} readFrom={null} />
    </TestRouter>
  </QueryClientProvider>);
  return { location: () => router!.location() };
}
const asked = (query: Query) => (vi.mocked(api.GET).mock.calls as unknown as [string, { params: { query: Query } }][])
  .some(([, init]) => !!init?.params?.query && JSON.stringify(init.params.query).includes(JSON.stringify(query).slice(1, -1)));

afterEach(() => { cleanup(); vi.clearAllMocks(); live.handlers.clear(); });

describe("a report's Open link: the chat at one message (#1125)", () => {
  it("opens at the message, shown and focused, with what came after it below and more by Show newer messages", async () => {
    backend();
    renderAt("/lounge?message=5");
    await waitFor(() => expect(document.activeElement?.id).toBe("message-5"));
    expect(document.activeElement?.hasAttribute("data-jump-target")).toBe(true);           // PT-14: highlighted
    expect(asked({ before: 6 })).toBe(true);
    await waitFor(() => expect(asked({ after: 5 })).toBe(true));                           // what came after it
    expect(await screen.findByText("message 7")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Show newer messages" }));
    expect(await screen.findByText("message 8")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show newer messages" })).toBeNull());   // at the newest
  });

  it("counts what arrives meanwhile, and Jump to latest goes back to the live chat, at the composer", async () => {
    backend();
    const { location } = renderAt("/lounge?message=5");
    await waitFor(() => expect(document.activeElement?.id).toBe("message-5"));
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    act(() => live.handlers.get("/topic/channels/ch2/messages")?.({ type: "message.created", payload: message(9) }));
    const bar = await screen.findByRole("button", { name: "Jump to latest · 1 new message" });
    fireEvent.click(bar);
    await waitFor(() => expect(location().search).not.toContain("message="));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Write a message" })));
    expect(screen.queryByRole("button", { name: /^Jump to latest/ })).toBeNull();
  });

  it("says a deleted message was deleted, and one it can't show isn't available, then shows the live chat", async () => {
    backend(message(5, { deleted: true, body: null }));
    renderAt("/lounge?message=5");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("That message was deleted."));
    cleanup();
    vi.clearAllMocks();
    backend(message(4));                                                                    // 5 isn't among them
    const { location } = renderAt("/lounge?message=5");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("That message isn't available."));
    await waitFor(() => expect(location().search).not.toContain("message="));
  });

  it("with no composer (read-only), Jump to latest sits where it would, and lands on the last message", async () => {
    backend();
    const { location } = renderAt("/lounge?message=5", { canWrite: false, currentEra: 1 });
    await waitFor(() => expect(document.activeElement?.id).toBe("message-5"));
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    await waitFor(() => expect(location().search).not.toContain("message="));
    await waitFor(() => expect(document.activeElement?.id).toBe("message-8"));
  });

  it("in an earlier era, Jump to latest goes to that era's last message, staying in it", async () => {
    backend();
    const { location } = renderAt("/lounge?message=5&era=1", { canWrite: true, currentEra: 2 });
    await waitFor(() => expect(document.activeElement?.id).toBe("message-5"));
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    await waitFor(() => expect(location().search).not.toContain("message="));
    expect(location().search).toContain("era=1");
    await waitFor(() => expect(document.activeElement?.id).toBe("message-8"));
  });
});
