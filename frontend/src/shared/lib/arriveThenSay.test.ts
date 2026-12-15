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

  it("takes focus back to the heading when the closed dialog returns it to its opener afterwards (#1654)", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<h1 data-club-title="">Robot Lab</h1><button aria-haspopup="menu">Member</button><input aria-label="Search" />';
    const say = vi.fn(() => document.activeElement?.textContent);
    arriveThenSay(say);
    expect(document.activeElement?.textContent).toBe("Robot Lab");
    document.querySelector<HTMLElement>("button")!.focus();                    // the menu trigger, late under load
    vi.advanceTimersByTime(700);
    expect(document.activeElement?.textContent).toBe("Robot Lab");
    expect(say).toHaveReturnedWith("Robot Lab");
  });

  it("leaves focus the person moved somewhere else on purpose", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<h1 data-club-title="">Robot Lab</h1><input aria-label="Search" />';
    arriveThenSay(vi.fn());
    document.querySelector<HTMLElement>("input")!.focus();
    vi.advanceTimersByTime(700);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Search");
  });

  it("leaves focus where a keyboard user Tabbed to after arriving, even on a menu's trigger (#1654)", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<h1 data-club-title="">Robot Lab</h1><button aria-haspopup="menu" aria-label="More">⋯</button>';
    arriveThenSay(vi.fn());
    expect(document.activeElement?.textContent).toBe("Robot Lab");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    document.querySelector<HTMLElement>("button")!.focus();                    // Tab lands on the header's ⋯
    vi.advanceTimersByTime(700);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("More");
  });
});
