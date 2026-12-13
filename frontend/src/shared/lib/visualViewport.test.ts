import { afterEach, describe, expect, it } from "vitest";
import { trackVisualViewport } from "./visualViewport";

function fakeWindow(vv: { height: number; offsetTop: number; scale: number; width?: number }, innerHeight = 844) {
  const listeners: Record<string, () => void> = {};
  const visualViewport = { width: 390, ...vv, addEventListener: (type: string, f: () => void) => { listeners[type] = f; }, removeEventListener: () => {} };
  return { win: { visualViewport, innerHeight, document } as unknown as Window, vv: visualViewport, fire: () => listeners.resize?.() };
}

afterEach(() => {
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.keyboard;
});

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

  it("mark the keyboard open while it takes the screen, and not for a rotation (#1074)", () => {
    const { win, vv, fire } = fakeWindow({ height: 844, offsetTop: 0, scale: 1 });
    trackVisualViewport(win);
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
    vv.height = 508;                                              // the keyboard opens
    fire();
    expect(document.documentElement.dataset.keyboard).toBe("open");
    vv.height = 844;                                              // and closes
    fire();
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
    Object.assign(vv, { width: 844, height: 390 });               // turned sideways: shorter, but no keyboard
    fire();
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
  });
});
