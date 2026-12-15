import { afterEach, describe, expect, it, vi } from "vitest";
import { watchRootFontSize } from "./rootFontSize";
import { trackTextSize } from "./textSize";

let report: (() => void) | null = null;
class FakeObserver {
  constructor(callback: () => void) { report = callback; }
  observe() {}
  disconnect() {}
}

/** The root font size, as the hidden 1rem box measures it (jsdom lays nothing out). */
let rem = 16;
function sizeTo(px: number) {
  rem = px;
  document.documentElement.style.fontSize = `${px}px`;
  report?.();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-large-text");
  report = null;
  rem = 16;
});

function stubLayout() {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: this.dataset.rootFontSize !== undefined ? rem : 0 } as DOMRect;
  });
}

describe("the root font size watcher (M-7, #1726)", () => {
  it("tells every listener when the text size changes, from one hidden box, and only then", () => {
    stubLayout();
    const one = vi.fn();
    const two = vi.fn();
    const stopOne = watchRootFontSize(one);
    const stopTwo = watchRootFontSize(two);
    expect(document.querySelectorAll("[data-root-font-size]")).toHaveLength(1);
    report?.();                                                     // the observer's first report: nothing changed
    expect(one).not.toHaveBeenCalled();
    sizeTo(32);
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).toHaveBeenCalledTimes(1);
    stopOne();
    stopTwo();
    expect(document.querySelector("[data-root-font-size]")).toBeNull();   // gone with the last listener
  });

  it("marks large text when the setting changes while the page is open, without a resize", () => {
    stubLayout();
    const stop = trackTextSize();
    expect(document.documentElement.hasAttribute("data-large-text")).toBe(false);
    sizeTo(32);                                                     // 200% text
    expect(document.documentElement.hasAttribute("data-large-text")).toBe(true);
    sizeTo(16);
    expect(document.documentElement.hasAttribute("data-large-text")).toBe(false);
    stop();
  });
});
