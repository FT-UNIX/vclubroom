import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewMessagesPill, useChatScroll } from "./useChatScroll";

afterEach(cleanup);

/** jsdom has no layout: each item is 50 px tall, the view 200 px. */
function Chat({ items, loadOlder = () => {}, pendingKey = "", extra = 0 }: { items: number[]; loadOlder?: () => void; pendingKey?: string; extra?: number }) {
  const scroll = useChatScroll({ oldestKey: items[0], newestKey: items.at(-1), count: items.length, hasOlder: true, loadingOlder: false, loadOlder, pendingKey });
  return (
    <div style={{ position: "relative" }}>
      <div data-testid="view" data-extra={extra} ref={(node) => {
        scroll.scrollRef.current = node;
        if (node && !Object.getOwnPropertyDescriptor(node, "scrollHeight")) {
          Object.defineProperty(node, "scrollHeight", { get: () => node.querySelectorAll("li").length * 50 + Number(node.dataset.extra ?? 0) });
          Object.defineProperty(node, "clientHeight", { value: 200 });
        }
      }} onScroll={scroll.onScroll}>
        <ul>{items.map((i) => <li key={i} id={`message-${i}`}>message {i}</li>)}</ul>
      </div>
      <NewMessagesPill count={scroll.unseen} onClick={scroll.jumpToBottom} />
      <button onClick={scroll.stickToBottom}>I send</button>
      <output aria-label="seeing">{String(scroll.seeing)}</output>
    </div>
  );
}

const view = () => screen.getByTestId("view");
const scrollTo = (top: number) => { view().scrollTop = top; fireEvent.scroll(view()); };

describe("useChatScroll (E58-S02)", () => {
  it("opens at the newest, and stays there when a message arrives while I'm at the bottom", () => {
    const { rerender } = render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
    expect(view().scrollTop).toBe(300);
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7]} />);
    expect(view().scrollTop).toBe(350);
    expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
  });

  it("while I read further up, new messages wait under the pill, which takes me down", () => {
    const { rerender } = render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
    scrollTo(0);
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7, 8]} />);
    expect(view().scrollTop).toBe(0);
    const pill = screen.getByRole("button", { name: "2 new messages" });
    view().scrollTo = vi.fn();
    fireEvent.click(pill);
    expect(view().scrollTo).toHaveBeenCalledWith({ top: 400, behavior: "smooth" });
    expect(document.activeElement?.id).toBe("message-8");                     // A2-23: the pill is gone, focus isn't lost
    expect(screen.queryByRole("button", { name: /new message/ })).toBeNull();
  });

  it("jumps instead of gliding under reduced motion (FV-7, #1742)", () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(prefers-reduced-motion: reduce)", media: query,
      addEventListener() {}, removeEventListener() {} })) as never;
    try {
      const { rerender } = render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
      scrollTo(0);
      rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7]} />);
      view().scrollTo = vi.fn();
      fireEvent.click(screen.getByRole("button", { name: "1 new message" }));
      expect(view().scrollTo).toHaveBeenCalledWith({ top: 350, behavior: "auto" });
    } finally {
      window.matchMedia = real;
    }
  });

  it("my own message brings me down wherever I was", () => {
    const { rerender } = render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
    scrollTo(0);
    fireEvent.click(screen.getByRole("button", { name: "I send" }));
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7]} />);
    expect(view().scrollTop).toBe(350);
  });

  it("older messages added above keep my place", () => {
    const { rerender } = render(<Chat items={[5, 6, 7, 8, 9, 10]} />);
    scrollTo(20);
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]} />);
    expect(view().scrollTop).toBe(220);                                        // 4 × 50 px added above
    act(() => {});
  });

  it("after I send, it holds the bottom until my message settles, so its Not sent line shows too", () => {
    const { rerender } = render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
    scrollTo(0);
    fireEvent.click(screen.getByRole("button", { name: "I send" }));
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7]} pendingKey="n7" />);
    expect(view().scrollTop).toBe(350);
    rerender(<Chat items={[1, 2, 3, 4, 5, 6, 7]} pendingKey="" extra={30} />);              // failed: one line taller
    expect(view().scrollTop).toBe(380);
  });
});

describe("NewMessagesPill (E58-S02 design review)", () => {
  it("announces the count politely, at most every 3 seconds, and a click keeps focus where it was", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<><input aria-label="Write" /><NewMessagesPill count={1} onClick={() => {}} /></>);
      const region = document.querySelector("[aria-live=polite]")!;
      act(() => { vi.advanceTimersByTime(0); });
      expect(region.textContent).toBe("1 new message");
      rerender(<><input aria-label="Write" /><NewMessagesPill count={3} onClick={() => {}} /></>);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(region.textContent).toBe("1 new message");                          // not yet: once every 3 s
      act(() => { vi.advanceTimersByTime(2000); });
      expect(region.textContent).toBe("3 new messages");

      const field = screen.getByRole("textbox", { name: "Write" });
      field.focus();
      const pressed = fireEvent.pointerDown(screen.getByRole("button", { name: "3 new messages" }));
      expect(pressed).toBe(false);                                               // default prevented: focus stays
      expect(document.activeElement).toBe(field);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the newest as seen only at the bottom of a visible tab (#1084)", () => {
    const seeing = () => screen.getByRole("status", { name: "seeing" }).textContent;
    render(<Chat items={[1, 2, 3, 4, 5, 6]} />);
    expect(seeing()).toBe("true");
    scrollTo(0);                                                                // reading further up, behind the pill
    expect(seeing()).toBe("false");
    scrollTo(300);
    expect(seeing()).toBe("true");

    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(seeing()).toBe("false");
    visibility.mockRestore();
  });
});
