import { createContext, useContext, useEffect } from "react";

export const SITE_NAME = "Clubroom";

/**
 * PT-1 (#1335): set by a layout that names its pages itself (ClubLayout: "Roles · Settings · Chess"), so the page
 * headers inside it stay quiet instead of overwriting it with their own word.
 */
export const TitleFromLayout = createContext(false);

/**
 * The browser tab's title, and what screen readers announce after a navigation (AppLayout): "Members · Chess ·
 * Clubroom". Back to the site's name when the page goes, so a page without a title never shows the previous one's.
 * A layout's title wins over its pages' (a parent's effect runs after its children's): ClubLayout names the section.
 */
export function usePageTitle(...parts: (string | null | undefined)[]) {
  useTitle(true, parts);
}

/** A page header's title: skipped inside a layout that names its pages (TitleFromLayout). */
export function useHeaderTitle(title: string) {
  useTitle(!useContext(TitleFromLayout), [title]);
}

function useTitle(enabled: boolean, parts: (string | null | undefined)[]) {
  const title = [...parts.filter((part): part is string => !!part), SITE_NAME].join(" · ");
  useEffect(() => {
    if (!enabled) return;
    document.title = title;
    return () => {
      document.title = SITE_NAME;
    };
  }, [enabled, title]);
}
