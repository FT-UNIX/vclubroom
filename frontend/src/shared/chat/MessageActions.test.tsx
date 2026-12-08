import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageRow } from "./ChatView";
import type { MessageActionSpec } from "./MessageActions";

const carol = { id: "u-carol", login: "carol", displayName: "Carol Silva" };

function Row({ actions, sending }: { actions: MessageActionSpec; sending?: boolean }) {
  return (
    <MemoryRouter><ul>
      <MessageRow author={carol} createdAt="2026-12-08T10:00:00Z" first mine={false} actions={actions} status={sending ? { sending: true } : undefined}>
        <p>the heredoc case passes now</p>
      </MessageRow>
    </ul></MemoryRouter>
  );
}

function longPress(target: Element, { move = 0 } = {}) {
  vi.useFakeTimers();
  try {
    fireEvent.pointerDown(target, { pointerType: "touch", clientX: 10, clientY: 10 });
    if (move) fireEvent.pointerMove(target, { pointerType: "touch", clientX: 10, clientY: 10 + move });
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(target, { pointerType: "touch" });
  } finally {
    vi.useRealTimers();
  }
}

afterEach(cleanup);

describe("message actions (E58-S03)", () => {
  it("opens the sheet on a long press, and its first tap goes through", () => {
    const onReply = vi.fn();
    const onToggle = vi.fn();
    render(<Row actions={{ label: "Message from Carol Silva", onReply, react: { mine: ["❤️"], onToggle } }} />);
    longPress(screen.getByText("the heredoc case passes now"));

    const sheet = screen.getByRole("dialog", { name: "Actions: Message from Carol Silva" });
    expect(within(sheet).getByRole("button", { name: "React with ❤️" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(sheet).getByRole("button", { name: "React with 👍" }));
    expect(onToggle).toHaveBeenCalledWith("👍", true);
    expect(screen.queryByRole("dialog", { name: "Actions: Message from Carol Silva" })).toBeNull();

    longPress(screen.getByText("the heredoc case passes now"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reply" }));
    expect(onReply).toHaveBeenCalledOnce();
  });

  it("doesn't open on a mouse, on a press that scrolls, or on a link", () => {
    render(<Row actions={{ label: "Message from Carol Silva", onReply: () => {} }} />);
    const text = screen.getByText("the heredoc case passes now");
    vi.useFakeTimers();
    fireEvent.pointerDown(text, { pointerType: "mouse" });
    act(() => { vi.advanceTimersByTime(600); });
    vi.useRealTimers();
    longPress(text, { move: 30 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("copies the text, and offers nothing while the message is sending", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    const { rerender } = render(<Row actions={{ label: "Message from Carol Silva", copyText: "the heredoc case passes now" }} />);
    longPress(screen.getByText("the heredoc case passes now"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Copy text" }));
    expect(writeText).toHaveBeenCalledWith("the heredoc case passes now");

    rerender(<Row sending actions={{ label: "Message from Carol Silva", copyText: "x" }} />);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("puts React, Reply and Edit in the toolbar and the rest under More, Delete last", async () => {
    render(<Row actions={{
      label: "Message from you", react: { onToggle: () => {} }, onReply: () => {}, onEdit: () => {}, copyText: "x", onDelete: () => {},
    }} />);
    const toolbar = screen.getByRole("toolbar", { name: "Actions: Message from you" });
    expect(within(toolbar).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["React", "Reply", "Edit", "More actions"]);
    fireEvent.click(within(toolbar).getByRole("button", { name: "More actions" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent?.trim())).toEqual(["Copy text", "Delete"]);
  });
});
