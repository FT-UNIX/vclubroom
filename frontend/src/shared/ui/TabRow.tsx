import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { CURRENT_TAB } from "./currentMark";

/**
 * One underline tab (E59-S03): People's tabs and Community's topics look the same, under a page's section chips. The
 * current one is marked by a primary bar and full-strength text, not by colour alone.
 */
export function tabClass(current: boolean) {
  return cn(
    "relative flex min-h-11 shrink-0 items-center gap-1.5 px-3 text-sm font-semibold whitespace-nowrap outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
    current ? CURRENT_TAB : "text-muted-foreground hover:text-foreground",              // MK-1: stays in forced colours
  );
}

/** The edge fade's width, which a selected tab is kept clear of. */
const FADE = 24;

/**
 * A row of underline tabs on a bottom border that scrolls sideways when it's wider than the screen, with a 24 px fade
 * on whichever edge has more (E59-S03). `end` sits after the row, outside the scroll (a filter such as Following).
 *
 * On a phone the scroll runs to the screen's edges, its 16 px inset inside it (#765): tabs past the edge show under the
 * fade, cut by the screen, so the row reads as one that scrolls rather than one that ends. The selected tab (the page's,
 * or a pressed filter) scrolls fully into view, clear of the fade, when the page opens and whenever it changes.
 */
export function TabRow({ as: Tag = "nav", label, end, children, className }: {
  as?: "nav" | "div"; label: string; end?: ReactNode; children: ReactNode; className?: string;
}) {
  const fade = useEdgeFade<HTMLDivElement>();
  useSelectedInView(fade.ref);
  return (
    // P1728-4 (#1728): at large text below lg, the end control takes its own line above, so the tabs get the width and
    // no label is cut by the fade; the tabs still sit on the row's border
    <Tag aria-label={label} role={Tag === "div" ? "group" : undefined} className={cn("-mx-4 flex items-end border-b sm:mx-0", end && "pr-4 sm:pr-0 max-lg:large-text:flex-wrap", className)}>
      <div ref={fade.ref} onScroll={fade.update} style={fade.style}
           // VW-1 (#1757): with the end on its own line, the tabs take the next whole line; flex-1 alone (basis 0) kept
           // them on the first, 0 px wide, so the topics vanished and Tab focused them out of sight
           className={cn("min-w-0 flex-1 overflow-x-auto scroll-px-4 pl-4 [scrollbar-width:none] sm:scroll-px-0 sm:pl-0", !end && "pr-4 sm:pr-0",
                         end && "max-lg:large-text:basis-full")}>
        <ul className="flex w-max min-w-full gap-1">{children}</ul>
      </div>
      {end && <div className="ml-1 flex shrink-0 items-center self-center border-l pl-2 max-lg:large-text:order-first max-lg:large-text:mb-1 max-lg:large-text:ml-0 max-lg:large-text:basis-full max-lg:large-text:justify-end max-lg:large-text:border-l-0">{end}</div>}
    </Tag>
  );
}

/** Scrolls the row so its selected tab is whole and clear of the fade: at once on the first paint, then smoothly. */
function useSelectedInView(ref: RefObject<HTMLElement | null>) {
  const shown = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    const selected = row?.querySelector('[aria-current="page"], [aria-pressed="true"]');
    if (!row || !selected || selected === shown.current) return;
    const box = row.getBoundingClientRect(), tab = selected.getBoundingClientRect();
    if (box.width === 0) return;                         // hidden (Community's topics in a room): when it shows
    const first = shown.current === null;
    shown.current = selected;
    const start = box.left + (row.scrollLeft > 0 ? FADE : 0), end = box.right - FADE;
    const by = tab.left < start ? tab.left - start : tab.right > end ? tab.right - end : 0;
    if (by === 0) return;
    const still = first || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    row.scrollTo({ left: row.scrollLeft + by, behavior: still ? "instant" : "smooth" });
  });
}

function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 1, end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);   // tabs that arrive later (topics) widen the list, not the row
    return () => observer.disconnect();
  }, [update]);
  const mask = edges.start || edges.end
    ? `linear-gradient(to right, ${edges.start ? "transparent, black 24px" : "black"}, ${edges.end ? "black calc(100% - 24px), transparent" : "black"})`
    : undefined;
  return { ref, update, style: mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined };
}
