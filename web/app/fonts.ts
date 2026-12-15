import localFont from "next/font/local";

/**
 * NS-3 (#1728): the display font (Jersey 10), preloaded with the page, and a fallback sized to its metrics while it
 * comes (next/font's adjustFontFallback), so headings in it don't reflow when it arrives (0.148 of layout shift on Home
 * at Slow 3G). The same file the SPA gets from @fontsource (theme.css), which the Next app then never fetches.
 */
export const displayFont = localFont({
  src: "../../node_modules/@fontsource/jersey-10/files/jersey-10-latin-400-normal.woff2",
  weight: "400",
  style: "normal",
  display: "swap",
  variable: "--font-jersey",
  fallback: ["ui-monospace", "monospace"],
  adjustFontFallback: "Arial",
});
