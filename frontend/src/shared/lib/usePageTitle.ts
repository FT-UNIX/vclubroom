import { useEffect, useId } from "react";
import { isolate } from "./bidi";

export const SITE_NAME = "Clubroom";

/**
 * Every title asked for by what's on screen. A page's own title wins over its layout's (#1183, AX-7): the layout's is
 * only a fallback. Among equals the one asked last wins. When a page goes, the title falls back to what's still on
 * screen, never to the bare site name while another page names itself (a 2FA step's title survived nothing before).
 */
const wanted = new Map<string, { title: string; fallback: boolean; at: number }>();
let counter = 0;

function show() {
  let best: { title: string; fallback: boolean; at: number } | undefined;
  for (const entry of wanted.values()) {
    if (!best || (best.fallback && !entry.fallback) || (best.fallback === entry.fallback && entry.at > best.at)) best = entry;
  }
  document.title = best?.title ?? SITE_NAME;
}

/**
 * The browser tab's title, and what screen readers hear after a navigation: "Members · Chess · Clubroom". A layout
 * passes `{ fallback: true }` (ClubLayout names the section) so the page inside it can name itself more precisely.
 */
export function usePageTitle(...args: (string | null | undefined | { fallback: boolean })[]) {
  const last = args[args.length - 1];
  const fallback = typeof last === "object" && last !== null && last.fallback;
  // PT-8 (#1233): a club's or person's name can't drag " · Clubroom" around (a right-to-left name is wrapped in FSI … PDI)
  const parts = args.filter((part): part is string => typeof part === "string" && !!part).map((part) => isolate(part));
  const title = [...parts, SITE_NAME].join(" · ");
  const id = useId();
  useEffect(() => {
    wanted.set(id, { title, fallback, at: ++counter });
    show();
    return () => {
      wanted.delete(id);
      show();
    };
  }, [id, title, fallback]);
}
