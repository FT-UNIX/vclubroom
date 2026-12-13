import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FullPageSpinner } from "./FullPageSpinner";

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("FullPageSpinner (EF-2)", () => {
  it("says a slow load is slow at 10 s, and that it failed at 30 s", () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    render(<FullPageSpinner onRetry={onRetry} />);
    expect(screen.queryByText("This is taking longer than usual.")).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText("This is taking longer than usual.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(screen.getByText(/Couldn't load this page/)).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});
