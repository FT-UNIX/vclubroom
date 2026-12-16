/**
 * #1089 (TL-44): global-error.tsx replaces the root layout, its <html> too, so it lost the dark class the layout and
 * theme-init.js set and was always light. It reads the same choice theme-init.js does (the cookie, else the device),
 * without the theme module, to stay small.
 */
export function prefersDark(): boolean {
  try {
    const chosen = /(?:^|; )vclubroom-theme=(light|dark|system)/.exec(document.cookie)?.[1] ?? "system";
    return chosen === "dark" || (chosen === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  } catch {
    return false;                                              // no document (rendered on the server): the default, light
  }
}
