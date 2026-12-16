import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabRow, tabClass } from "./TabRow";

/** jsdom has no layout: a row 358 px wide (16 to 374) and tabs 80 px apart, each 70 px wide. */
function layOut(scrollTo: ReturnType<typeof vi.fn>) {
  const row = screen.getByRole("navigation", { name: "People" }).querySelector("div")!;
  row.getBoundingClientRect = () => ({ left: 16, right: 374, width: 358 }) as DOMRect;
  row.scrollTo = scrollTo as never;
  screen.getAllByRole("link").forEach((tab, i) => {
    tab.getBoundingClientRect = () => ({ left: 16 + i * 80, right: 86 + i * 80, width: 70 }) as DOMRect;
  });
}

function Row({ current }: { current: number }) {
  return (
    <TabRow label="People">
      {["Friends", "Requests", "Following", "Followers", "Blocked"].map((name, i) => (
        <li key={name}><a href={`#${name}`} aria-current={i === current ? "page" : undefined} className={tabClass(i === current)}>{name}</a></li>
      ))}
    </TabRow>
  );
}

afterEach(cleanup);

describe("TabRow (#765)", () => {
  it("scrolls a selected tab past the edge fully into view, clear of the fade: at once first, smoothly after", () => {
    const scrollTo = vi.fn();
    const view = render(<Row current={0} />);              // no layout yet (hidden): nothing shown
    layOut(scrollTo);
    view.rerender(<Row current={4} />);                    // Blocked: 336 to 406, past 374 - 24
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 406 - (374 - 24), behavior: "instant" });
    view.rerender(<Row current={3} />);                    // Followers is in view: stays
    view.rerender(<Row current={4} />);
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 56, behavior: "smooth" });
  });

  it("leaves a selected tab that's already in view where it is", () => {
    const scrollTo = vi.fn();
    const view = render(<Row current={0} />);
    layOut(scrollTo);
    view.rerender(<Row current={1} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("runs the scroll to the screen's edges on a phone, its inset inside it", () => {
    render(<Row current={0} />);
    const nav = screen.getByRole("navigation", { name: "People" });
    expect(nav.className).toContain("-mx-4");
    expect(nav.className).not.toMatch(/(^| )px-4/);
    expect(nav.querySelector("div")!.className).toMatch(/pl-4.*pr-4|pr-4.*pl-4/);
  });

  it("at large text below lg, puts the tabs on a whole line of their own under the end control (VW-1, #1757)", () => {
    render(<TabRow label="Topics" end={<button type="button">Following</button>}><li><a href="#all" aria-current="page">Everything</a></li></TabRow>);
    const nav = screen.getByRole("navigation", { name: "Topics" });
    const [scroller, end] = Array.from(nav.children) as HTMLElement[];
    expect(nav.className).toContain("max-lg:large-text:flex-wrap");
    expect(end!.className).toContain("max-lg:large-text:basis-full");
    expect(scroller!.className).toContain("max-lg:large-text:basis-full");   // never 0 px wide beside it
    cleanup();
    render(<Row current={0} />);
    expect(screen.getByRole("navigation", { name: "People" }).querySelector("div")!.className).not.toContain("basis-full");
  });
});
