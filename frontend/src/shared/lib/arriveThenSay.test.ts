import { afterEach, describe, expect, it, vi } from "vitest";
import { arriveThenSay } from "./arriveThenSay";

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

describe("arriveThenSay (PT-35)", () => {
  it("focuses the club's name once it's there, then says it", () => {
    vi.useFakeTimers();
    const say = vi.fn();
    arriveThenSay(say);
    vi.advanceTimersByTime(200);
    document.body.innerHTML = '<h1 data-club-title="">Robot Lab</h1>';
    vi.advanceTimersByTime(60);
    expect(document.activeElement?.textContent).toBe("Robot Lab");
    vi.advanceTimersByTime(700);
    expect(say).toHaveBeenCalledTimes(1);
  });

  it("stops waiting and never says it once cancelled, as when its component goes away", () => {
    vi.useFakeTimers();
    const say = vi.fn();
    const cancel = arriveThenSay(say);
    vi.advanceTimersByTime(100);
    cancel();
    document.body.innerHTML = '<h1 data-club-title="">Robot Lab</h1>';
    vi.advanceTimersByTime(10_000);
    expect(say).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
