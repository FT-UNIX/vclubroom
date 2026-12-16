import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ChatRoom, type ChatChannel } from "./ChatRoom";

/** A thread's list items without its day and New dividers (CK-3 made them plain list items). */
const messageRows = (list: HTMLElement) => within(list).getAllByRole("listitem").filter((li) => !li.hasAttribute("data-divider"));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() } }));
vi.mock("./typing", () => ({ sendChatTyping: vi.fn() }));      // E40-S01: its POST is tested on its own
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/features/media/uploadMedia", () => ({ uploadMedia: vi.fn(() => Promise.resolve("m-1")) }));
const live = vi.hoisted(() => ({ handlers: new Map<string, (envelope: { type: string; payload: unknown }) => void>() }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: (envelope: { type: string; payload: unknown }) => void) => {
    if (destination) live.handlers.set(destination, handler);
  },
}));

const message = (id: number, body: string, clientNonce = `n${id}`) => ({ id, body, clientNonce, author: { displayName: "Ada" }, createdAt: "2026-10-19T17:00:00Z" });

/** Two pages: the newest (no cursor) has messages 2 and 3, the older one message 1. */
function backend() {
  vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query: { before?: number } } }) =>
    Promise.resolve({ data: init.params.query.before
      ? { items: [message(1, "first")], nextBefore: null }
      : { items: [message(2, "second"), message(3, "third")], nextBefore: 2 } })) as never);
}

function renderRoom(channel: ChatChannel = { id: "ch2", canWrite: true, currentEra: 1 }, readFrom?: number | null) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/lounge" path="/lounge"><ChatRoom channel={channel} readFrom={readFrom} /></TestRouter></QueryClientProvider>);
}

const bodies = () => messageRows(screen.getByRole("list", { name: "Messages" })).map((li) => li.querySelector("p:last-child")?.textContent);
const push = (type: string, payload: unknown) => act(() => live.handlers.get("/topic/channels/ch2/messages")?.({ type, payload }));
const pushMine = (type: string, payload: unknown) => act(() => live.handlers.get("/user/queue/chat")?.({ type, payload }));
const write = (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: text } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Write a message" }), { key: "Enter" });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChatRoom", () => {
  it("shows the history oldest first and loads older messages above", async () => {
    backend();
    renderRoom();

    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await waitFor(() => expect(bodies()).toEqual(["first", "second", "third"]));
  });

  it("shows my message at once as sending, then once only, whether the answer or the push comes first", async () => {
    backend();
    let answer!: (value: unknown) => void;
    vi.mocked(api.POST).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    renderRoom();
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));

    write("hello");
    expect(await screen.findByRole("img", { name: "Sending" })).toBeTruthy();                 // E58-S02: the clock
    const sent = vi.mocked(api.POST).mock.calls[0]?.[1] as { body: { body: string; clientNonce: string } };
    expect(sent.body.body).toBe("hello");
    push("message.created", message(4, "hello", sent.body.clientNonce));                 // the push wins the race
    await waitFor(() => expect(screen.queryByRole("img", { name: "Sending" })).toBeNull());
    await act(async () => answer({ data: message(4, "hello", sent.body.clientNonce) }));
    expect(bodies()).toEqual(["second", "third", "hello"]);
  });

  it("appends other people's messages, and a deleted one leaves no trace (DA-1)", async () => {
    backend();
    renderRoom();
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));

    push("message.created", message(5, "from Bob"));
    push("message.created", message(5, "from Bob"));                                     // a repeat changes nothing
    await waitFor(() => expect(bodies()).toEqual(["second", "third", "from Bob"]));
    push("message.deleted", { ...message(3, ""), body: null, deleted: true });
    await waitFor(() => expect(bodies()).toEqual(["second", "from Bob"]));
    expect(screen.queryByText("Message deleted.")).toBeNull();
  });

  it("keeps messages that come without a nonce, each one (RT-3, #1358)", async () => {
    backend();
    renderRoom();
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));
    push("message.created", message(6, "from a bot", null as unknown as string));
    push("message.created", message(7, "and another", null as unknown as string));   // not "the same nonce" as the last
    await waitFor(() => expect(bodies()).toEqual(["second", "third", "from a bot", "and another"]));
  });

  it("offers a retry with the same nonce when sending fails", async () => {
    backend();
    vi.mocked(api.POST).mockRejectedValueOnce(new Error("Network down")).mockResolvedValueOnce({ data: message(6, "again?") } as never);
    renderRoom();
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));

    write("again?");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(2));
    const nonces = vi.mocked(api.POST).mock.calls.map((call) => (call[1] as { body: { clientNonce: string } }).body.clientNonce);
    expect(nonces[1]).toBe(nonces[0]);
  });

  it("announces other people's new messages to screen readers, not mine", async () => {
    backend();
    vi.mocked(api.POST).mockImplementation(((_path: string, init: { body: { body: string; clientNonce: string } }) =>
      Promise.resolve({ data: message(8, init.body.body, init.body.clientNonce) })) as never);   // the server echoes what was sent
    renderRoom();
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));
    const live = document.querySelector('[aria-live="polite"]')!;

    push("message.created", { ...message(7, "anyone up?"), author: { displayName: "Bob" } });
    await waitFor(() => expect(live.textContent).toBe("Bob: anyone up?"));
    write("me!");
    await waitFor(() => expect(api.POST).toHaveBeenCalled());
    const nonce = (vi.mocked(api.POST).mock.calls[0]?.[1] as { body: { clientNonce: string } }).body.clientNonce;
    push("message.created", message(8, "me!", nonce));
    await waitFor(() => expect(bodies()).toContain("me!"));
    expect(live.textContent).toBe("Bob: anyone up?");
  });

  it("only reads when the viewer cannot write", async () => {
    backend();
    renderRoom({ id: "ch2", canWrite: false, currentEra: 1 });
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
    // FM-1 (#1455): only some roles may post here; it isn't archived
    expect(screen.getByText(/You can read this channel, but only some members can post here\./)).toBeTruthy();
    expect(screen.queryByText(/archived/)).toBeNull();
  });

  it("adds no line of its own under an archived channel's one banner (FM-1, #1455 review)", async () => {
    backend();
    renderRoom({ id: "ch2", canWrite: false, archived: true, currentEra: 1 });
    await waitFor(() => expect(bodies()).toEqual(["second", "third"]));
    expect(screen.queryByText(/This channel was archived\./)).toBeNull();          // ChannelPage's banner says it
    expect(screen.queryByText(/only some members can post/)).toBeNull();
  });

  it("sends a photo without text once it has uploaded, and shows attachments in the history", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [
      { ...message(2, ""), media: [{ id: "m-0", kind: "IMAGE", url: "/media/board.png" }] },
    ], nextBefore: null } } as never);
    vi.mocked(api.POST).mockReturnValue(new Promise(() => {}) as never);
    renderRoom();

    await waitFor(() => expect(document.querySelector("img[src=\"/media/board.png\"]")).not.toBeNull());
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [new File(["x"], "move.png", { type: "image/png" })] } });
    const sendButton = screen.getByRole("button", { name: /^Send/ });
    await waitFor(() => expect(sendButton.hasAttribute("disabled")).toBe(false));
    fireEvent.click(sendButton);

    await waitFor(() => expect(api.POST).toHaveBeenCalled());
    expect((vi.mocked(api.POST).mock.calls[0]?.[1] as { body: { body: string; mediaIds: string[] } }).body)
      .toMatchObject({ body: "", mediaIds: ["m-1"] });
    expect(screen.getByText("1 attachment")).toBeTruthy();                                  // shown as sending
  });

  it("marks the channel read and shows a New divider where I stopped (E24-S02)", async () => {
    backend();                                                                   // messages 2 and 3, newest page
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    renderRoom({ id: "ch2", canWrite: true, currentEra: 1 }, 2);

    const divider = await waitFor(() => { const found = document.querySelector<HTMLElement>('[data-divider="new"]'); if (!found) throw new Error("no divider yet"); return found; });
    expect(divider.nextElementSibling?.textContent).toContain("third");          // E58-S01: right above it
    expect(api.PUT).toHaveBeenCalledWith("/api/channels/{channelId}/messages/read",
      expect.objectContaining({ params: { path: { channelId: "ch2" } } }));
  });

  it("marks read up to the last message shown when leaving, not past it (#376)", async () => {
    backend();                                                                   // messages 2 and 3, newest page
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    const { unmount } = renderRoom({ id: "ch2", canWrite: true, currentEra: 1 }, 2);
    await screen.findByText("third");
    vi.mocked(api.PUT).mockClear();
    unmount();
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/channels/{channelId}/messages/read",
      { params: { path: { channelId: "ch2" } }, body: { lastSeenMessageId: 3 } }));
  });

  it("shows no divider on a first visit", async () => {
    backend();
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    renderRoom({ id: "ch2", canWrite: true, currentEra: 1 }, null);

    await screen.findByText("third");
    expect(document.querySelector('[data-divider="new"]')).toBeNull();
  });

  it("hears who's typing on my own queue, for this channel only (#1334)", async () => {
    backend();
    renderRoom();
    await screen.findByText("third");
    pushMine("chat.typing", { channelId: "other", user: { id: "u8", displayName: "Rui" } });
    pushMine("chat.typing", { channelId: "ch2", user: { id: "u9", displayName: "Bob" } });
    await waitFor(() => expect(screen.getByTestId("typing-line").textContent).toContain("Bob"));
    expect(screen.getByTestId("typing-line").textContent).not.toContain("Rui");
    push("typing", { channelId: "ch2", user: { id: "u7", displayName: "Old" } });         // an older server's, ignored
    expect(screen.getByText("third")).toBeTruthy();
  });
});

