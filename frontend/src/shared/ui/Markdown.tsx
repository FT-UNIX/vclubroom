import { onDemand } from "./onDemand";
import { cn } from "@/shared/lib/utils";
import { EmojiText } from "./customEmoji";

/**
 * User-written Markdown (posts, club descriptions, feed excerpts). The renderer (MarkdownRenderer.tsx) weighs about
 * 30 KB, so it loads only for a body that uses Markdown at all (E43-S03b, #718): plain text, which most posts are,
 * renders here as the renderer would render it, one paragraph with the place's custom emoji drawn.
 */
const load = () => import("./MarkdownRenderer");
// LZ-4 (#1697): a renderer that can't load leaves the text as written (its loading look), never the page's error
const Renderer = onDemand(() => load().then((m) => m.Markdown));
const WordsRenderer = onDemand(() => load().then((m) => m.MarkdownWords));

/**
 * Starts loading the renderer as soon as data holding Markdown arrives (a feed page), before it renders, so the
 * fallback below shows rarely, at most once a visit (design review of E43-S13). Plain text loads nothing. Not fetched
 * in idle time on every visit: that alone would spend the 260 KB ratchet (web/scripts/size-budget.mjs).
 */
export function preloadMarkdown(texts: (string | null | undefined)[]) {
  if (texts.some((text) => text && !isPlainText(text))) void load().catch(() => { /* the render retries */ });
}

/** The look of rendered Markdown, shared by the plain path and the renderer. */
export const MARKDOWN_CLASS = cn(
  "space-y-3 text-sm leading-relaxed break-words",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-xl [&_h2]:text-lg [&_h1,&_h2,&_h3]:font-semibold",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3",
  "[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_table]:border-collapse",                         // its scroll region wraps it (PH-2, MarkdownRenderer)
  "[&_th,&_td]:border [&_th,&_td]:px-2 [&_th,&_td]:py-1 [&_th]:bg-muted [&_th]:text-left [&_th]:font-medium",
  "[&_li:has(>input)]:list-none [&_ul:has(>li>input)]:pl-0 [&_li>input]:mr-1.5 [&_del]:text-muted-foreground",
);

/**
 * True when Markdown would render the text as one plain paragraph: no character Markdown or GFM gives a meaning to
 * (emphasis, code, headings, quotes, links, images, tables, strikethrough, escapes, HTML and entities), no line break
 * (lists, paragraphs, breaks), no list or ordered-list start, and nothing GFM links on its own (URLs, www., e-mail).
 * Conservative: anything doubtful goes to the renderer.
 */
export function isPlainText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/[*_`#>[\]!|~<\\&\n\r]/.test(trimmed)) return false;
  if (/^([-+=]|\d+[.)])(\s|$)/.test(trimmed)) return false;
  if (/https?:|www\.|\S@\S+\.\S/i.test(trimmed)) return false;
  return true;
}

/** Only images from this site load: the CSP blocks others (07-security §7), and they could track who reads. */
export function isSameSite(src: string): boolean {
  try {
    return new URL(src, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** The pictures of this site in a Markdown body, in order (MV-4: they join the post's viewer after its attachments). */
export function markdownImages(body: string | undefined): { src: string; alt: string }[] {
  if (!body) return [];
  return [...body.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)]
    .map((m) => ({ alt: m[1] ?? "", src: m[2] ?? "" }))
    .filter((image) => image.src && isSameSite(image.src));
}

/** A Markdown excerpt as its words only (no ** or _), with the place's custom emoji drawn (E39-S02: feed excerpts). */
export function MarkdownWords({ children }: { children: string }) {
  if (isPlainText(children)) return <EmojiText>{children.trim()}</EmojiText>;
  return <WordsRenderer loading={children} failed={() => children}>{children}</WordsRenderer>;
}

/**
 * Renders user-written Markdown (posts, club descriptions), with GitHub's extensions: bare links, tables, task lists
 * and strikethrough. Raw HTML is never rendered, and rehype-sanitize strips anything unsafe that Markdown itself can
 * express (e.g. javascript: links). Until the renderer arrives, the text shows as it was written.
 */
export function Markdown({ children, className, onImage, headingsBelow, pictureAlt }: {
  children: string; className?: string;
  /** #1678 (MD-1): a picture in the text without its own alt says this ("Picture from Ana Silva"). */
  pictureAlt?: string;
  /** E62-S01 (MV-4): this site's pictures become buttons that open the post's viewer at the src. */
  onImage?: (src: string) => void;
  /** The level of the heading the text sits under (2 under a card's h2): its # renders a level below that. */
  headingsBelow?: number;
}) {
  if (isPlainText(children)) {
    const text = children.trim();
    return <div dir="auto" className={cn(MARKDOWN_CLASS, className)}>{text && <p dir="auto"><EmojiText>{text}</EmojiText></p>}</div>;
  }
  // Until the renderer arrives: the text as written, in the same style and paragraphs, so only the syntax changes
  const fallback = (
    <div dir="auto" className={cn(MARKDOWN_CLASS, className)}>
      {children.trim().split(/\n\s*\n/).map((paragraph, i) => <p key={i} dir="auto" className="whitespace-pre-wrap">{paragraph}</p>)}
    </div>
  );
  return <Renderer className={className} onImage={onImage} headingsBelow={headingsBelow} pictureAlt={pictureAlt} loading={fallback} failed={() => fallback}>{children}</Renderer>;
}
