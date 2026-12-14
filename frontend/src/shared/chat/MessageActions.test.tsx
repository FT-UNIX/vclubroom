import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageRow } from "./ChatView";
import type { MessageActionSpec } from "./MessageActions";

const carol = { id: "u-carol", login: "carol", displayName: "Carol Silva" };

function Row({ actions, sending, children }: { actions: MessageActionSpec; sending?: boolean; children?: React.ReactNode }) {
  return (
    <TestRouter><ul>
      <MessageRow author={carol} createdAt="2026-12-08T10:00:00Z" first mine={false} actions={actions} status={sending ? { sending: true } : undefined}>
        {children ?? <p>the heredoc case passes now</p>}
      </MessageRow>
    </ul></TestRouter>
  );
}

function longPress(target: Element, { move = 0 } = {}) {
  vi.useFakeTimers();
  try {
    fireEvent.pointerDown(target, { pointerType: "touch", clientX: 10, clientY: 10 });
    if (move) fireEvent.pointerMove(target, { pointerType: "touch", clientX: 10, clientY: 10 + move });
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(target, { pointerType: "touch" });
    act(() => { vi.advanceTimersByTime(450); });                      // past the moment the lifting click is swallowed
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

    const sheet = screen.getByRole("dialog", { name: /^Actions for message from Carol Silva/ });
    expect(within(sheet).getByRole("button", { name: "React with ❤️" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(sheet).getByRole("button", { name: "React with 👍" }));
    expect(onToggle).toHaveBeenCalledWith("👍", true);
    expect(screen.queryByRole("dialog", { name: /^Actions for message from Carol Silva/ })).toBeNull();

    longPress(screen.getByText("the heredoc case passes now"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reply" }));
    expect(onReply).toHaveBeenCalledOnce();
  });

  it("has a visible Close button in the sheet, and gives focus back to the message (E58-S13, PT-6)", async () => {
    render(<Row actions={{ label: "Message from Carol Silva", onReply: () => {} }} />);
    longPress(screen.getByText("the heredoc case passes now"));
    const close = within(screen.getByRole("dialog")).getByRole("button", { name: "Close" });
    expect(close.className).toContain("size-11");                       // 44 px
    fireEvent.click(close);
    expect(screen.queryByRole("dialog")).toBeNull();
    // PT-2: focus goes back to the message (its toolbar's tab stop), not to the page
    await waitFor(() => expect(document.activeElement?.closest("li")).toBeTruthy());
    expect(document.activeElement?.tagName).toBe("BUTTON");
  });

  it("opens on a link-only message, with Copy link, and on a picture-only one (PK-3, #1176)", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true, writable: true });
    render(<Row actions={{ label: "Message from Carol Silva", copyText: "https://example.org/blitz", onReply: () => {} }}>
      <p><a href="https://example.org/blitz">https://example.org/blitz</a></p>
    </Row>);
    longPress(screen.getByRole("link", { name: "https://example.org/blitz" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://example.org/blitz"));
    cleanup();

    render(<Row actions={{ label: "Message from Carol Silva", onReply: () => {} }}>
      <button type="button" aria-label="Open the picture"><img alt="" src="data:," /></button>
    </Row>);
    longPress(screen.getByRole("button", { name: "Open the picture" }));
    expect(screen.getByRole("dialog", { name: /^Actions for message from Carol Silva/ })).toBeTruthy();
  });

  it("doesn't open on a mouse, or on a press that scrolls", () => {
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
    const toolbar = screen.getByRole("toolbar", { name: /^Actions for message from you/ });
    expect(within(toolbar).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["React", "Reply", "Edit", "More actions"]);
    fireEvent.click(within(toolbar).getByRole("button", { name: "More actions" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent?.trim())).toEqual(["Copy text", "Delete"]);
  });

  it("comes after the message for Tab, and Esc in the picker gives focus back to React (design review)", () => {
    render(<Row actions={{ label: "Message from Carol Silva", react: { onToggle: () => {} }, onReply: () => {} }} />);
    const row = screen.getByRole("listitem");
    const text = screen.getByText("the heredoc case passes now");
    const toolbar = screen.getByRole("toolbar");
    expect(text.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.lastElementChild === toolbar || toolbar.compareDocumentPosition(row.lastElementChild!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const react = within(toolbar).getByRole("button", { name: "React" });
    fireEvent.click(react);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "React with 👍" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Pick a reaction" })).toBeNull();
    expect(document.activeElement).toBe(react);
  });

  it("quotes a message too tall to show above the sheet", () => {
    const tall = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(2000);
    try {
      render(<Row actions={{ label: "Message from Carol Silva", author: "Carol Silva", copyText: "the heredoc case passes now" }} />);
      longPress(screen.getByText("the heredoc case passes now"));
      expect(within(screen.getByRole("dialog")).getByText(/: the heredoc case passes now/).textContent).toBe("Carol Silva: the heredoc case passes now");
    } finally {
      tall.mockRestore();
    }
  });

  it("swallows the click that ends a long press, even when the sheet is under the finger", () => {
    const onReply = vi.fn();
    render(<Row actions={{ label: "Message from Carol Silva", onReply }} />);
    vi.useFakeTimers();
    try {
      const text = screen.getByText("the heredoc case passes now");
      fireEvent.pointerDown(text, { pointerType: "touch", clientX: 10, clientY: 10 });
      act(() => { vi.advanceTimersByTime(500); });
      fireEvent.pointerUp(text, { pointerType: "touch" });
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reply" }));   // the lifting click
      expect(onReply).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is one tab stop, named with author and time; arrows, Home and End move inside (design review)", () => {
    render(<Row actions={{ label: "Message from Carol Silva", react: { onToggle: () => {} }, onReply: () => {}, copyText: "x" }} />);
    const toolbar = screen.getByRole("toolbar", { name: /^Actions for message from Carol Silva, \d\d:\d\d$/ });
    const buttons = within(toolbar).getAllByRole("button");
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
    buttons[0]!.focus();
    fireEvent.keyDown(buttons[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons.map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(buttons[1]!, { key: "End" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[0]);                                    // wraps
    fireEvent.keyDown(buttons[0]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2]!, { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
  });
});

