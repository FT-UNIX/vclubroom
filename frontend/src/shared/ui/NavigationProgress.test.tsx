import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationProgress, PROGRESS_DELAY_MS } from "./NavigationProgress";

let pending = false;
vi.mock("@/shared/navigation", () => ({ useNavigationPending: () => pending }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  pending = false;
});

const bar = () => document.querySelector("[data-slot=navigation-progress]");

describe("the loading bar (E57-S08)", () => {
  it("waits 150 ms, so fast page changes don't flicker it, and goes when the page is there", () => {
    const { rerender } = render(<NavigationProgress />);
    expect(bar()).toBeNull();

    pending = true;
    rerender(<NavigationProgress />);
    act(() => vi.advanceTimersByTime(PROGRESS_DELAY_MS - 1));
    expect(bar()).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(bar()).not.toBeNull();
    expect(bar()!.getAttribute("aria-hidden")).toBe("true");     // the route announcer speaks for it

    pending = false;
    rerender(<NavigationProgress />);
    expect(bar()).toBeNull();
  });

  it("never shows for a page change faster than the delay", () => {
    const { rerender } = render(<NavigationProgress />);
    pending = true;
    rerender(<NavigationProgress />);
    act(() => vi.advanceTimersByTime(100));
    pending = false;
    rerender(<NavigationProgress />);
    act(() => vi.advanceTimersByTime(500));
    expect(bar()).toBeNull();
  });
});
