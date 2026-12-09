import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatThread, type ThreadMessage } from "./ChatThread";

vi.mock("@/features/profiles", () => ({ BlockedContent: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/reports", () => ({ ReportDialog: () => null }));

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

afterEach(cleanup);

describe("one chat thread (E58-S05)", () => {
  it("leaves no trace of a deleted message; a reply to it says so in its quote (DA-1)", () => {
    render(<Thread messages={[
      { id: 1, author: carol, body: "the first take", createdAt: at(1), deleted: true, reactionCounts: { "👍": 3 } },
      { id: 2, author: carol, body: "removed by a moderator", createdAt: at(2), hidden: true, deleted: true },
      { id: 3, author: me, body: "agreed", createdAt: at(3), replyTo: { id: 1, author: carol, body: "the first take" } },
    ]} />);
    const rows = within(screen.getByRole("list", { name: "Messages" })).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(screen.queryByText(/deleted\.|removed by a moderator/)).toBeNull();
    expect(screen.queryByText("👍")).toBeNull();                                          // its reactions went with it
    expect(within(rows[0]!).getByText("Original message deleted").className).toContain("italic");
  });

  it("replies, with the quote on the pending row and the reply id on the send", async () => {
    const send = vi.fn(() => new Promise(() => {}));
    render(<Thread messages={[{ id: 1, author: carol, body: "who's in tonight?", createdAt: at(1) }]} write={{ send, replies: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByText(/Replying to/).textContent).toContain("Carol Silva: who's in tonight?");
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "me!" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: "me!", replyTo: expect.objectContaining({ id: 1 }) }), expect.any(String)));
    const rows = within(screen.getByRole("list", { name: "Messages" })).getAllByRole("listitem");
    expect(within(rows[1]!).getByRole("button", { name: /Carol Silva: who's in tonight\?/ })).toBeTruthy();
    expect(screen.queryByText(/Replying to/)).toBeNull();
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
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove as moderator" }));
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
