import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatView } from "./ChatView";
import { ChatLayoutProvider } from "./chatLayout";

// a short screen (200% text on a phone): the page scrolls, and the chat keeps to the newest as the messages come
let grew: (() => void) | null = null;
class FakeObserver {
  constructor(callback: () => void) { grew = callback; }
  observe() {}
  disconnect() { grew = null; }
}

beforeEach(() => {
  document.documentElement.dataset.short = "";
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((done) => { done(0); return 1; });
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.short;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  grew = null;
});

// No composer: its own observer (toasts above it, #1890) would be the one FakeObserver keeps; this is about following
const Chat = ({ waiting }: { waiting: boolean }) => (
  <ChatLayoutProvider>{() => <ChatView label="Lounge" waiting={waiting}><p>messages</p></ChatView>}</ChatLayoutProvider>
);

describe("a slow chat opens at the newest messages (NS-2, #1728)", () => {
  it("keeps to the newest for as long as the first messages take, with no timer, then lets go", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Chat waiting />);
    act(() => { vi.advanceTimersByTime(13_000); });                   // Slow 3G: they come 13 s later
    vi.mocked(window.scrollTo).mockClear();
    act(() => grew?.());
    expect(window.scrollTo).toHaveBeenCalled();
    rerender(<Chat waiting={false} />);                               // they're in: one more, then the person's
    expect(grew).toBeNull();
    vi.useRealTimers();
  });

  it("stops at the person's own scroll", () => {
    render(<Chat waiting />);
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(grew).toBeNull();
  });

  it("isn't stopped by typing", () => {
    render(<Chat waiting />);
    fireEvent.keyDown(window, { key: "a" });
    expect(grew).not.toBeNull();
  });
});
