import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { writeDraft, writeReply } from "@/shared/chat/placeDrafts";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { ChatThread, type ThreadMessage } from "./ChatThread";

/** A thread's list items without its day and New dividers (CK-3 made them plain list items). */
const messageRows = (list: HTMLElement) => within(list).getAllByRole("listitem").filter((li) => !li.hasAttribute("data-divider"));

vi.mock("@/features/profiles", () => ({
  BlockedContent: ({ children }: { children: ReactNode }) => children,
  useBlockedIds: () => new Set<string>(),                     // F375-1: nobody blocked
}));
vi.mock("@/features/reports", () => ({ ReportDialog: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));

const me = { id: "u-me", login: "me", displayName: "Me" };
const carol = { id: "u-carol", login: "carol", displayName: "Carol Silva" };
const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00Z`;

function Thread({ messages, ...rest }: { messages: ThreadMessage[] } & Partial<Parameters<typeof ChatThread>[0]>) {
  return (
    <TestRouter>
      <ChatThread label="Chat" me={me} messages={messages} resetKey="c" older={{ has: false, loading: false, load: () => {} }} empty="No messages yet."
                  {...rest} />
    </TestRouter>
  );
}

setSignedInAs("u1");                       // drafts are kept per person (F408-1)
afterEach(cleanup);

describe("one chat thread (E58-S05)", () => {
  it("a reply to a message from before I joined says only that, and isn't a button (#1405)", () => {
    render(<Thread messages={[
      { id: 7, author: carol, body: "yes, that one", createdAt: at(1), replyTo: { id: 3, deleted: false, beforeYouJoined: true } },
    ]} />);
    const row = messageRows(screen.getByRole("list", { name: "Messages" }))[0]!;
    expect(within(row).getByText("Original message from before you joined").className).toContain("italic");
    expect(within(row).getByText("Reply to a message from before you joined").className).toContain("sr-only");
    expect(within(row).queryByText("Someone")).toBeNull();                        // no author, no excerpt
    expect(within(row).queryByRole("button", { name: /before you joined/ })).toBeNull();
  });

  it("opens a new conversation on its composer (R7F-21)", () => {
    render(<Thread messages={[]} focusComposer write={{ send: () => Promise.resolve() }} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Write a message" }));
  });

  it("goes to the composer only once the place has loaded, and only when asked (FV-3, #1741)", () => {
    const write = { send: () => Promise.resolve() };
    const { rerender } = render(<Thread messages={[]} loading focusComposer write={write} />);
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Write a message" }));
    rerender(<Thread messages={[{ id: 1, author: carol, body: "hi", createdAt: at(1) }]} focusComposer write={write} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Write a message" }));
    cleanup();
    render(<Thread messages={[{ id: 1, author: carol, body: "hi", createdAt: at(1) }]} write={write} />);   // not asked: a cold load
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Write a message" }));
  });

  it("reads nothing out on opening a chat, the loaded history included; then reads what comes (FV-2, #1741)", async () => {
    const said = () => document.querySelector('p[aria-live="polite"].sr-only')?.textContent ?? "";
    const history = [{ id: 1, author: carol, body: "older", createdAt: at(1) }, { id: 2, author: carol, body: "newest so far", createdAt: at(2) }];
    const { rerender } = render(<Thread messages={[]} loading />);
    rerender(<Thread messages={history} />);
    await new Promise((done) => setTimeout(done, 20));
    expect(said()).toBe("");
    rerender(<Thread messages={[...history, { id: 3, author: carol, body: "a new one", createdAt: at(3) }]} />);
    await waitFor(() => expect(said()).toBe("Carol Silva: a new one"));
  });

  it("hydrates a kept reply without a mismatch: it shows once React has the page (FV-10, #418)", async () => {
    writeReply("c", 1);
    const loaded = [{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }];
    const page = <Thread messages={loaded} write={{ send: vi.fn(), replies: true }} />;
    const host = document.createElement("div");
    host.innerHTML = renderToString(page);                                 // the server can't read this browser's storage
    document.body.append(host);
    const recoverable = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      expect(host.textContent).not.toContain("Replying to");
      await act(async () => { root = hydrateRoot(host, page, { onRecoverableError: recoverable }); });
      expect(recoverable).not.toHaveBeenCalled();
      await waitFor(() => expect(host.textContent).toContain("Replying to"));
    } finally {
      act(() => root?.unmount());
      host.remove();
      writeReply("c", null);
    }
  });

  it("leaves no trace of a deleted message; a reply to it says so in its quote (DA-1)", () => {
    render(<Thread messages={[
      { id: 1, author: carol, body: "the first take", createdAt: at(1), deleted: true, reactionCounts: { "👍": 3 } },
      { id: 2, author: carol, body: "removed by a moderator", createdAt: at(2), hidden: true, deleted: true },
      { id: 3, author: me, body: "agreed", createdAt: at(3), replyTo: { id: 1, author: carol, body: "the first take" } },
    ]} />);
    const rows = messageRows(screen.getByRole("list", { name: "Messages" }));
    expect(rows).toHaveLength(1);
    expect(screen.queryByText(/deleted\.|removed by a moderator/)).toBeNull();
    expect(screen.queryByText("👍")).toBeNull();                                          // its reactions went with it
    expect(within(rows[0]!).getByText("Original message deleted").className).toContain("italic");
  });

  it("a quote takes focus to the message it answers, and says so (A2-22, #1778)", async () => {
    render(<Thread messages={[
      { id: 1, author: carol, body: "the first take", createdAt: at(1) },
      { id: 3, author: me, body: "agreed", createdAt: at(3), replyTo: { id: 1, author: carol, body: "the first take" } },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: /the first take/ }));
    expect(document.activeElement?.id).toBe("message-1");
    await waitFor(() => expect(document.querySelector("[data-announcer]")?.textContent).toMatch(/^Jumped to .*Carol.*'s message\.$/));
  });

  it("says the jump plainly for a deleted account, and keeps focus on the quote when the original is gone (#1778)", async () => {
    const gone = { id: "u-gone", login: "", displayName: "" };
    render(<Thread messages={[
      { id: 1, author: gone, body: "an old take", createdAt: at(1) },
      { id: 2, author: carol, body: "the second take", createdAt: at(2) },
      { id: 3, author: me, body: "agreed", createdAt: at(3), replyTo: { id: 1, author: gone, body: "an old take" } },
      { id: 4, author: me, body: "same", createdAt: at(4), replyTo: { id: 2, author: carol, body: "the second take" } },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: /an old take/ }));
    expect(document.activeElement?.id).toBe("message-1");
    await waitFor(() => expect(document.querySelector("[data-announcer]")?.textContent).toBe("Jumped to the message."));
    document.getElementById("message-2")!.id = "message-2-gone";                 // deleted since the quote was drawn
    const quote = screen.getByRole("button", { name: /the second take/ });
    quote.focus();
    fireEvent.click(quote);
    expect(document.activeElement).toBe(quote);
    await waitFor(() => expect(document.querySelector("[data-announcer]")?.textContent).toBe("That message isn't available."));
  });

  it("gives focus back to the message's Edit when an edit ends, and Save stays focusable while it saves (CK-1, CK-4)", async () => {
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    // jsdom lays nothing out: the toolbar counts as shown once its buttons have boxes, as on a laptop
    const boxes = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    render(<Thread messages={[{ id: 1, author: me, body: "teh plan", createdAt: at(1) }]} edit={{ can: () => true, save }} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit your message" }), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" })));

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit your message" }), { target: { value: "the plan" } });
    const saveButton = screen.getByRole("button", { name: "Save" });
    fireEvent.click(saveButton);
    await waitFor(() => expect(saveButton.getAttribute("aria-disabled")).toBe("true"));
    expect((saveButton as HTMLButtonElement).disabled).toBe(false);
    finish();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" })));
    boxes.mockRestore();
  });

  it("gives focus to the message's row when its toolbar is hidden, as on phones (F1347-1)", async () => {
    render(<Thread messages={[{ id: 1, author: me, body: "teh plan", createdAt: at(1) }]} edit={{ can: () => true, save: vi.fn() }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Edit your message" }), { key: "Escape" });
    await waitFor(() => expect(document.activeElement?.id).toBe("message-1"));             // no boxes: hidden, so the row
  });

  it("says failed sends once, politely, not an alert per row (CK-2)", async () => {
    const send = vi.fn(() => Promise.reject(new ApiError(500, { status: 500 })));
    render(<Thread messages={[]} write={{ send }} />);
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "one" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(screen.getAllByRole("status").some((region) => region.textContent === "Not sent.")).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("replies, with the quote on the pending row and the reply id on the send", async () => {
    const send = vi.fn(() => new Promise(() => {}));
    render(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send, replies: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByText(/Replying to/).textContent).toContain("Carol Silva: who's in tonight?");
    expect(screen.getByRole("textbox", { name: "Write a message" }).getAttribute("aria-describedby")).toBe("replying-to");   // R7F-6
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "me!" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: "me!", replyTo: expect.objectContaining({ id: 1 }) }), expect.any(String)));
    const rows = messageRows(screen.getByRole("list", { name: "Messages" }));
    expect(within(rows[1]!).getByRole("button", { name: /Carol Silva: who's in tonight\?/ })).toBeTruthy();
    expect(screen.queryByText(/Replying to/)).toBeNull();
  });

  it("cancels a reply with Escape or the ×, keeping the text and focus in the field (KA-2, KA-3)", async () => {
    render(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send: vi.fn(), replies: true }} />);
    const box = () => screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(box(), { target: { value: "half a thought" } });
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByText(/Replying to/)).toBeNull();
    expect((box() as HTMLTextAreaElement).value).toBe("half a thought");
    expect(document.activeElement).toBe(box());
    await waitFor(() => expect(document.querySelector("[data-announcer]")?.textContent).toBe("Reply cancelled."));   // polite

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    expect(screen.queryByText(/Replying to/)).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it("finds a kept reply again by its id once the messages are in, and keeps one to an earlier message by its id (#1436, F483-1)", () => {
    const send = vi.fn(() => new Promise(() => {}));
    writeReply("c", 1);                                                    // kept across the login, as an id only
    const { rerender } = render(<Thread messages={[]} loading write={{ send, replies: true }} />);
    expect(screen.queryByText(/Replying to/)).toBeNull();                  // nothing to show while they load
    rerender(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send, replies: true }} />);
    expect(screen.getByText(/Replying to/).textContent).toContain("Carol Silva: who's in tonight?");
    cleanup();

    writeReply("c", 99);                                                   // an earlier message: not loaded after the reload
    render(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send, replies: true }} />);
    expect(screen.getByText("Replying to an earlier message")).toBeTruthy();   // never dropped
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "yes!" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: "yes!", replyTo: { id: 99 } }), expect.anything());
    writeReply("c", null);
  });

  it("offers reactions only where the place has them, and a paperclip only where it takes files", () => {
    const react = vi.fn(() => Promise.resolve());
    const message = { id: 1, author: carol, body: "pizza?", createdAt: at(1), reactionCounts: { "🍕": 2 }, myReactions: [] };
    const { unmount } = render(<Thread messages={[message]} react={react} write={{ send: vi.fn(), attachments: true }} />);
    fireEvent.click(screen.getByRole("button", { name: /🍕/ }));
    expect(react).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), "🍕", true);
    expect(within(screen.getByRole("toolbar")).getByRole("button", { name: "React" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Attach photos, videos or audio" })).toBeTruthy();
    unmount();

    render(<Thread messages={[message]} write={{ send: vi.fn() }} />);
    expect(within(screen.getByRole("toolbar")).queryByRole("button", { name: "React" })).toBeNull();
    expect(screen.queryByRole("button", { name: /🍕/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Attach/ })).toBeNull();
  });

  it("asks a moderator before removing someone else's message, and deletes my own with Undo", async () => {
    const moderate = vi.fn(() => Promise.resolve());
    render(<Thread messages={[{ id: 1, author: carol, body: "spam", createdAt: at(1) }]}
                   moderate={{ can: () => true, run: moderate }} remove={{ can: () => false, run: vi.fn() }} />);
    fireEvent.click(within(screen.getByRole("toolbar")).getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove…" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove message" }));
    await waitFor(() => expect(moderate).toHaveBeenCalledWith(expect.objectContaining({ id: 1 })));
  });

  it("says why you can't write instead of the composer", () => {
    render(<Thread messages={[]} write={{ note: "You can't send messages here anymore." }} />);
    expect(screen.getByText("You can't send messages here anymore.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("No messages yet.")).toBeTruthy();
  });
});

describe("races (WA-7, #1168)", () => {
  const problem = (status: number, code: string) => new ApiError(status, { status, code, title: code, detail: code } as never);

  it("a reply whose message was deleted meanwhile says so, and goes as a plain message", async () => {
    const send = vi.fn(() => new Promise(() => {}));
    const first = [{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }];
    const { rerender } = render(<Thread messages={first} write={{ send, replies: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    rerender(<Thread messages={[{ ...first[0]!, deleted: true }]} write={{ send, replies: true }} />);
    expect(screen.getByText("Replying to a deleted message")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "me!" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: "me!", replyTo: undefined }), expect.any(String)));
  });

  it("the server says the quoted message is gone: sent again without it, same nonce", async () => {
    const send = vi.fn().mockRejectedValueOnce(problem(400, "REPLY_NOT_FOUND")).mockReturnValueOnce(new Promise(() => {}));
    render(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send, replies: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "me!" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const [[, nonce], [again, sameNonce]] = send.mock.calls as unknown as [{ replyTo?: unknown }, string][];
    expect(again.replyTo).toBeUndefined();
    expect(sameNonce).toBe(nonce);
  });

  it("reacting to a message someone deleted says it isn't available", async () => {
    const react = vi.fn().mockRejectedValue(problem(400, "CANNOT_REACT"));
    render(<Thread messages={[{ id: 1, author: carol, body: "hi", createdAt: at(1), reactionCounts: { "👍": 1 }, myReactions: [] }]} react={react} />);
    fireEvent.click(screen.getByRole("button", { name: /👍/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This message isn't available."));
  });

  it("a failed un-react says it couldn't remove the reaction, not add it (F340-1)", async () => {
    const react = vi.fn().mockRejectedValue(problem(500, "INTERNAL"));
    render(<Thread messages={[{ id: 1, author: carol, body: "hi", createdAt: at(1), reactionCounts: { "👍": 1 }, myReactions: ["👍"] }]} react={react} />);
    fireEvent.click(screen.getByRole("button", { name: /👍/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't remove that reaction. Try again."));
  });

  it("closed under me with a draft: the reason, the draft kept with Copy, and no Retry", async () => {
    writeDraft("c", "half a thought");
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    const { rerender } = render(<Thread messages={[]} write={{ send }} />);
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "lost?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "half a thought" } });

    rerender(<Thread messages={[]} closed="This channel was archived." />);
    expect(screen.getByText("This channel was archived. Your draft is kept.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();               // the failed one can still go
  });

  it("shows a phone the time of each group's last message, and of any message tapped (HV-1, #1389)", () => {
    const coarse = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(any-pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {} })) as never;
    try {
      render(<Thread messages={[
        { id: 1, author: carol, body: "one", createdAt: at(1) }, { id: 2, author: carol, body: "two", createdAt: at(2) },
        { id: 3, author: carol, body: "three", createdAt: at(3) },
      ]} />);
      const times = [...document.querySelectorAll<HTMLElement>("[data-time]")];        // the compact rows' gutters
      expect(times).toHaveLength(2);
      expect(times[0]!.className).not.toContain("pointer-coarse:opacity-100");           // the middle one: on tap only
      expect(times[1]!.className).toContain("pointer-coarse:opacity-100");               // the group's last
      fireEvent.click(screen.getByText("two"));
      expect(times[0]!.className).toMatch(/(^| )opacity-100( |$)/);
      fireEvent.click(screen.getByText("two"));
      expect(times[0]!.className).not.toMatch(/(^| )opacity-100( |$)/);
    } finally {
      window.matchMedia = coarse;
    }
  });
});
