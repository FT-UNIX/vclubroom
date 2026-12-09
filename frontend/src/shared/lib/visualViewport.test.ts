import { afterEach, describe, expect, it } from "vitest";
import { trackVisualViewport } from "./visualViewport";

function fakeWindow(vv: { height: number; offsetTop: number; scale: number }, innerHeight = 844) {
  const listeners: Record<string, () => void> = {};
  const visualViewport = { ...vv, addEventListener: (type: string, f: () => void) => { listeners[type] = f; }, removeEventListener: () => {} };
  return { win: { visualViewport, innerHeight, document } as unknown as Window, vv: visualViewport, fire: () => listeners.resize?.() };
}

afterEach(() => document.documentElement.removeAttribute("style"));

describe("the visual viewport variables (SA-1, iOS keyboard)", () => {
  it("say how much the keyboard covers, and the height left", () => {
    const { win, vv, fire } = fakeWindow({ height: 844, offsetTop: 0, scale: 1 });
    trackVisualViewport(win);
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("0px");
    vv.height = 508;                                              // the keyboard opens
    fire();
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("336px");
    expect(document.documentElement.style.getPropertyValue("--vv-height")).toBe("508px");
  });

  it("ignore pinch-zoom, which shrinks the visual viewport too", () => {
    const { win, vv, fire } = fakeWindow({ height: 844, offsetTop: 0, scale: 1 });
    trackVisualViewport(win);
    Object.assign(vv, { height: 400, scale: 2 });
    fire();
    expect(document.documentElement.style.getPropertyValue("--vv-height")).toBe("844px");
  });
});
