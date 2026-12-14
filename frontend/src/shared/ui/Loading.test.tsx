import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Loading } from "./Loading";

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Loading (R8I-1, F388-1)", () => {
  it("says what's loading after half a second, outside the busy region", () => {
    vi.useFakeTimers();
    render(<Loading label="Loading your clubs…"><p>skeleton</p></Loading>);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");                                 // a fast load says nothing
    expect(status.closest("[aria-busy]")).toBeNull();
    act(() => { vi.advanceTimersByTime(500); });
    expect(status.textContent).toBe("Loading your clubs…");
  });
});
