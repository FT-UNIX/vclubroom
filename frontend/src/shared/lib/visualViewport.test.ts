import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { trackVisualViewport, useShortScreen } from "./visualViewport";

function fakeWindow(vv: { height: number; offsetTop: number; scale: number; width?: number }, innerHeight = 844, coarse = true, shortByText = false) {
  const listeners: Record<string, () => void> = {};
  const visualViewport = { width: 390, ...vv, addEventListener: (type: string, f: () => void) => { listeners[type] = f; }, removeEventListener: () => {} };
  const matchMedia = (query: string) => ({ matches: (query === "(pointer: coarse)" && coarse) || (query === "(max-height: 32.5rem)" && shortByText) });
  return { win: { visualViewport, innerHeight, document, matchMedia } as unknown as Window, vv: visualViewport, fire: () => listeners.resize?.() };
}

/** A field with focus, as when the keyboard opens for it. */
function typeIn() {
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  return field;
}

afterEach(() => {
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.keyboard;
  delete document.documentElement.dataset.short;
  document.body.replaceChildren();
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
    typeIn();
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

  it("count a shorter window as a keyboard only while typing on a touch screen (F437-2)", () => {
    const desk = fakeWindow({ height: 900, offsetTop: 0, scale: 1 }, 900, false);
    trackVisualViewport(desk.win);
    typeIn();
    desk.vv.height = 600;                                         // devtools docked, with a field focused
    desk.fire();
    expect(document.documentElement.dataset.keyboard).toBeUndefined();

    const phone = fakeWindow({ height: 844, offsetTop: 0, scale: 1 });
    trackVisualViewport(phone.win);
    (document.activeElement as HTMLElement | null)?.blur();
    phone.vv.height = 508;                                        // shorter, but nothing to type in (a find bar)
    phone.fire();
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
  });

  it("mark a short screen under 520 px, and keep it through a pinch-zoom (TZ-2, F437-4)", () => {
    const { win, vv, fire } = fakeWindow({ height: 844, offsetTop: 0, scale: 1, width: 844 });
    trackVisualViewport(win);
    expect(document.documentElement.dataset.short).toBeUndefined();
    Object.assign(vv, { height: 500 });                           // landscape phone
    fire();
    expect(document.documentElement.dataset.short).toBe("");
    Object.assign(vv, { height: 250, scale: 2 });                 // pinch-zoom: frozen
    fire();
    expect(document.documentElement.dataset.short).toBe("");
    Object.assign(vv, { height: 600, scale: 1 });
    fire();
    expect(document.documentElement.dataset.short).toBeUndefined();
  });

  it("mark a short screen when CSS's short: query matches too, as at 200% text on a tall phone (P1725-1)", () => {
    const { win } = fakeWindow({ height: 760, offsetTop: 0, scale: 1 }, 844, true, true);
    trackVisualViewport(win);
    expect(document.documentElement.dataset.short).toBe("");
    delete document.documentElement.dataset.short;
    const { win: normal } = fakeWindow({ height: 760, offsetTop: 0, scale: 1 }, 844, true, false);
    trackVisualViewport(normal);
    expect(document.documentElement.dataset.short).toBeUndefined();
  });

  it("useShortScreen follows data-short, and only it (F437-1)", async () => {
    const { result } = renderHook(() => useShortScreen());
    expect(result.current).toBe(false);
    await act(async () => { document.documentElement.dataset.short = ""; });
    expect(result.current).toBe(true);
    await act(async () => { delete document.documentElement.dataset.short; });
    expect(result.current).toBe(false);
  });
});
