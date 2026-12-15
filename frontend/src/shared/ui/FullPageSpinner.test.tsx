import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FullPageSpinner } from "./FullPageSpinner";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("FullPageSpinner (EF-2, PT-9)", () => {
  it("says a slow load is slow at 10 s, and never calls a load still coming failed (RL-2)", () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    render(<FullPageSpinner onRetry={onRetry} />);
    expect(screen.queryByText("This is taking longer than usual.")).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText("This is taking longer than usual.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.queryByText(/Couldn't load this page/)).toBeNull();     // still loading: still the slow line
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("switches to the offline page at once when the browser goes offline, and retries a second after it's back", () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    render(<FullPageSpinner onRetry={onRetry} />);
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(screen.getByText("This page needs a connection. It loads by itself when you're back.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();                       // a polite status
    act(() => { window.dispatchEvent(new Event("online")); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
