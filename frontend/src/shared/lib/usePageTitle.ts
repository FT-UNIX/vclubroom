import { createContext, useContext, useEffect, useId } from "react";

export const SITE_NAME = "Clubroom";

/**
 * PT-1 (#1335): set by a layout that names its pages itself (ClubLayout: "Roles · Settings · Chess"), so the page
 * headers inside it stay quiet instead of naming the page with their own word.
 */
export const TitleFromLayout = createContext(false);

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

type TitleArg = string | null | undefined | { fallback: boolean };

/**
 * The browser tab's title, and what screen readers hear after a navigation: "Members · Chess · Clubroom". A layout
 * passes `{ fallback: true }` (ClubLayout names the section) so the page inside it can name itself more precisely.
 */
export function usePageTitle(...args: TitleArg[]) {
  useTitle(true, args);
}

/** A page header's title: skipped inside a layout that names its pages (TitleFromLayout, PT-1). */
export function useHeaderTitle(title: string) {
  useTitle(!useContext(TitleFromLayout), [title]);
}

function useTitle(enabled: boolean, args: TitleArg[]) {
  const last = args[args.length - 1];
  const fallback = typeof last === "object" && last !== null && last.fallback;
  const parts = args.filter((part): part is string => typeof part === "string" && !!part);
  const title = [...parts, SITE_NAME].join(" · ");
  const id = useId();
  useEffect(() => {
    if (!enabled) return;
    wanted.set(id, { title, fallback, at: ++counter });
    show();
    return () => {
      wanted.delete(id);
      show();
    };
  }, [enabled, id, title, fallback]);
}
