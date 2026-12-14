import { afterEach, describe, expect, it, vi } from "vitest";
import { afterPageSettles, SETTLE_MS } from "./afterPageSettles";

afterEach(() => vi.useRealTimers());

describe("afterPageSettles (#1556)", () => {
  it("runs after idle time and the settle delay, and not once cancelled", () => {
    vi.useFakeTimers();
    const then = vi.fn();
    afterPageSettles(then);                                            // jsdom: loaded, no requestIdleCallback
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(then).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(then).toHaveBeenCalledTimes(1);
    const never = vi.fn();
    afterPageSettles(never)();
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(never).not.toHaveBeenCalled();
  });
});
