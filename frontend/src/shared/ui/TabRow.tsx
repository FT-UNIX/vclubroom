import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

/**
 * One underline tab (E59-S03): People's tabs and Community's topics look the same, under a page's section chips. The
 * current one is marked by a primary bar and full-strength text, not by colour alone.
 */
export function tabClass(current: boolean) {
  return cn(
    "relative flex min-h-11 shrink-0 items-center gap-1.5 px-3 text-sm font-semibold whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
    current ? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:bg-primary" : "text-muted-foreground hover:text-foreground",
  );
}

/**
 * A row of underline tabs on a bottom border that scrolls sideways when it's wider than the screen, with a 24 px fade
 * on whichever edge has more (E59-S03). `end` sits after the row, outside the scroll (a filter such as Following).
 */
export function TabRow({ as: Tag = "nav", label, end, children, className }: {
  as?: "nav" | "div"; label: string; end?: ReactNode; children: ReactNode; className?: string;
}) {
  const fade = useEdgeFade<HTMLDivElement>();
  return (
    <Tag aria-label={label} role={Tag === "div" ? "group" : undefined} className={cn("-mx-4 flex items-end border-b px-4 sm:mx-0 sm:px-0", className)}>
      <div ref={fade.ref} onScroll={fade.update} style={fade.style} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        <ul className="flex w-max min-w-full gap-1">{children}</ul>
      </div>
      {end && <div className="ml-1 flex shrink-0 items-center self-center border-l pl-2">{end}</div>}
    </Tag>
  );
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
