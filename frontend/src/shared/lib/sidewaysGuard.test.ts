import { afterEach, describe, expect, it, vi } from "vitest";
import { watchSideways } from "./sidewaysGuard";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.documentElement.removeAttribute("data-no-clip"); document.body.innerHTML = ""; });

describe("the sideways-scroll guard (PT-25)", () => {
  it("does nothing in production: html keeps its clip", () => {
    watchSideways(false)();
    expect(document.documentElement.hasAttribute("data-no-clip")).toBe(false);
  });

  it("in development drops the clip and names the widest element when the page is too wide", () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    document.body.innerHTML = '<pre class="wide">a very long line</pre>';
    vi.spyOn(document.documentElement, "scrollWidth", "get").mockReturnValue(window.innerWidth + 40);
    vi.spyOn(document.querySelector(".wide")!, "getBoundingClientRect").mockReturnValue({ right: window.innerWidth + 40 } as DOMRect);
    const stop = watchSideways(true);
    expect(document.documentElement.hasAttribute("data-no-clip")).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('<pre.wide> "a very long line"'));
    vi.advanceTimersByTime(2000);
    expect(error).toHaveBeenCalledTimes(1);                                   // once per element
    stop();
  });
});
