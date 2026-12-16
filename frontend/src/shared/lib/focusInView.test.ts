import { afterEach, describe, expect, it, vi } from "vitest";
import { coveredBottom, keepFocusInView } from "./focusInView";

const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON: () => ({}) });

afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

describe("focus never lands under the bottom bars (VS-9, #1758)", () => {
  it("measures the tab bar and a stuck composer, ignoring what isn't at the bottom", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    document.body.innerHTML = `<nav data-bottom-tabs style="position:fixed"></nav><div data-covers-bottom style="position:sticky"></div><div data-covers-bottom style="position:static"></div>`;
    const [tabs, composer, still] = Array.from(document.body.children) as HTMLElement[];
    tabs!.getBoundingClientRect = () => box(672, 128) as DOMRect;           // 200 %: the tab bar is 128 px
    composer!.getBoundingClientRect = () => box(560, 240) as DOMRect;       // stuck to the bottom, 240 px
    still!.getBoundingClientRect = () => box(100, 300) as DOMRect;          // not a bar
    expect(coveredBottom()).toBe(240);
    composer!.getBoundingClientRect = () => box(300, 100) as DOMRect;       // scrolled away from the bottom
    expect(coveredBottom()).toBe(128);
  });

  it("brings a control Tab lands on under them into view, and leaves one in the clear", async () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => { run(0); return 1; });
    document.body.innerHTML = `<nav data-bottom-tabs style="position:fixed"></nav><a href="#a">under</a><a href="#b">clear</a>`;
    const [tabs, under, clear] = Array.from(document.body.children) as HTMLElement[];
    tabs!.getBoundingClientRect = () => box(672, 128) as DOMRect;
    under!.getBoundingClientRect = () => box(676, 40) as DOMRect;
    clear!.getBoundingClientRect = () => box(300, 40) as DOMRect;
    under!.scrollIntoView = vi.fn();
    clear!.scrollIntoView = vi.fn();
    const stop = keepFocusInView();
    under!.focus();
    clear!.focus();
    expect(under!.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(clear!.scrollIntoView).not.toHaveBeenCalled();
    expect(document.documentElement.style.getPropertyValue("--covered-bottom")).toBe("128px");
    stop();
  });

  it("brings a tab cut by a sideways-scrolling row into it (TW-2)", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => { run(0); return 1; });
    document.body.innerHTML = `<nav style="overflow-x:auto"><a href="#rules">Rules</a></nav>`;
    const row = document.querySelector("nav")!;
    const tab = row.querySelector("a")!;
    Object.defineProperty(row, "scrollWidth", { value: 600 });
    Object.defineProperty(row, "clientWidth", { value: 358 });
    row.getBoundingClientRect = () => box(100, 44) as DOMRect;              // x 0..390
    tab.getBoundingClientRect = () => ({ ...box(102, 40), left: 360, right: 435 }) as DOMRect;
    tab.scrollIntoView = vi.fn();
    const stop = keepFocusInView();
    tab.focus();
    expect(tab.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    stop();
  });
});
