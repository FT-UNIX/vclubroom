import type { Metadata } from "next";

export const SITE_NAME = "Clubroom";

/**
 * A page's title and description for the tab, search results and share previews (E43-S04, release-1-5-gaps.md NX-4):
 * "Chess Club · Clubroom". Next replaces a parent's openGraph and twitter objects rather than merging them, so each
 * page gets whole ones. Their image is the site's share card (public/share-card.png, #1128), which a page with its own replaces
 * ({ ownImage: true }: a club profile's opengraph-image file next to it). NX-W2 (#717): the page's own address as its
 * canonical one ("./", which Next resolves against the path, without the query), so ?ref and utm links aren't indexed
 * as copies.
 */
export function pageMetadata(title: string | null, description: string, { ownImage = false } = {}): Metadata {
  const full = title ? `${title} · ${SITE_NAME}` : SITE_NAME;
  // Left out, not undefined, for a page with its own: a present key, even undefined, hides the file's image
  const images = ownImage ? {} : { images: [{ url: "/share-card.png", width: 1200, height: 630, alt: SITE_NAME, type: "image/png" }] };
  return {
    title: full,
    description,
    alternates: { canonical: "./" },
    openGraph: { title: full, description, siteName: SITE_NAME, type: "website", locale: "en", ...images },
    twitter: { card: "summary_large_image", title: full, description, ...images },
  };
}

/**
 * Markdown as one line of plain words, at most `max` characters, cut at a word with "…": the description of a club
 * in search results and share previews (NX-4: its first 160 characters).
 */
export function excerpt(markdown: string | null | undefined, max = 160): string {
  const text = (markdown ?? "")
    .replace(/```[\s\S]*?```/g, " ")                 // code blocks
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")        // images: their alt text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")         // links: their text
    .replace(/<[^>]+>/g, " ")                        // HTML, which the site never renders anyway
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")   // headings, quotes, list markers
    .replace(/[*_~`]+/g, "")                         // emphasis, strikethrough, inline code
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?–-]+$/, "")}…`;
}

/** A page's searchParams as the browser's URLSearchParams would read them (the first value of a repeated one first). */
export async function searchParamsOf(params: Promise<Record<string, string | string[] | undefined>>): Promise<URLSearchParams> {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(await params)) {
    for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) result.append(key, one);
  }
  return result;
}

/** A request's query string from an object, leaving out what's undefined, as openapi-fetch writes it. */
export function queryString(query: Record<string, string | number | boolean | undefined | null>): string {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null) result.set(key, String(value));
  const text = result.toString();
  return text ? `?${text}` : "";
}
