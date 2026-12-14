import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypingLine, typingText, useTypingSignal, useTypists } from "./typing";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("typing indicators (E40-S01)", () => {
  it("names one, two, then several people", () => {
    expect(typingText([])).toBeNull();
    expect(typingText(["Ana"])).toBe("Ana is typing");
    expect(typingText(["Ana", "Rui"])).toBe("Ana and Rui are typing");
    expect(typingText(["Ana", "Rui", "Eva"])).toBe("Several people are typing");
  });

  it("fades 6 seconds after the last signal, at once on their message, and never shows me", () => {
    const { result } = renderHook(() => useTypists("me"));
    act(() => result.current.typing({ id: "me", displayName: "Me" }));
    expect(result.current.names).toEqual([]);

    act(() => result.current.typing({ id: "a", displayName: "Ana" }));
    act(() => result.current.typing({ id: "r", displayName: "Rui" }));
    expect(result.current.names).toEqual(["Ana", "Rui"]);

    act(() => result.current.stopped("r"));                 // Rui sent his message
    expect(result.current.names).toEqual(["Ana"]);

    act(() => { vi.advanceTimersByTime(5000); });
    act(() => result.current.typing({ id: "a", displayName: "Ana" }));   // still typing: the 6 s start again
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.names).toEqual(["Ana"]);
    act(() => { vi.advanceTimersByTime(1200); });
    expect(result.current.names).toEqual([]);
  });

  it("signals at most every 3 seconds while I type, and again right after I send", () => {
    const send = vi.fn();
    const { result } = renderHook(() => useTypingSignal(send));
    act(() => { result.current.typed(); result.current.typed(); });
    expect(send).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(3000); result.current.typed(); });
    expect(send).toHaveBeenCalledTimes(2);
    act(() => { result.current.stop(); result.current.typed(); });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("shows one muted line with the dots, and nothing when nobody types", () => {
    const { rerender } = render(<TypingLine names={[]} />);
    expect(screen.getByTestId("typing-line").textContent).toBe("");
    rerender(<TypingLine names={["Ana"]} />);
    expect(screen.getByTestId("typing-line").textContent).toBe("Ana" + "is typing");
    expect(screen.getByText("Ana").className).toContain("truncate");
    expect(screen.getByTestId("typing-line").querySelectorAll(".typing-dot")).toHaveLength(3);
  });

  it("never shows someone I blocked, and drops them at once when I block them (R9V-13, #1247)", () => {
    let hidden = new Set(["r"]);
    const { result, rerender } = renderHook(() => useTypists("me", hidden));
    act(() => result.current.typing({ id: "r", displayName: "Rui" }));
    act(() => result.current.typing({ id: "a", displayName: "Ana" }));
    expect(result.current.names).toEqual(["Ana"]);
    const before = result.current.typing;
    hidden = new Set(["r"]);                                   // the same people, a new Set: the same callback
    rerender();
    expect(result.current.typing).toBe(before);
    hidden = new Set(["r", "a"]);
    rerender();
    expect(result.current.names).toEqual([]);
  });
});
