import { lazy, Suspense } from "react";
import { cn } from "@/shared/lib/utils";
import { EmojiText } from "./customEmoji";

/**
 * User-written Markdown (posts, club descriptions, feed excerpts). The renderer (MarkdownRenderer.tsx) weighs about
 * 30 KB, so it loads only for a body that uses Markdown at all (E43-S03b, #718): plain text, which most posts are,
 * renders here as the renderer would render it, one paragraph with the place's custom emoji drawn.
 */
const Renderer = lazy(() => import("./MarkdownRenderer").then((m) => ({ default: m.Markdown })));
const WordsRenderer = lazy(() => import("./MarkdownRenderer").then((m) => ({ default: m.MarkdownWords })));

/** The look of rendered Markdown, shared by the plain path and the renderer. */
export const MARKDOWN_CLASS = cn(
  "space-y-3 text-sm leading-relaxed break-words",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-xl [&_h2]:text-lg [&_h1,&_h2,&_h3]:font-semibold",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3",
  "[&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:border-collapse",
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
  return <Suspense fallback={children}><WordsRenderer>{children}</WordsRenderer></Suspense>;
}

/**
 * Renders user-written Markdown (posts, club descriptions), with GitHub's extensions: bare links, tables, task lists
 * and strikethrough. Raw HTML is never rendered, and rehype-sanitize strips anything unsafe that Markdown itself can
 * express (e.g. javascript: links). Until the renderer arrives, the text shows as it was written.
 */
export function Markdown({ children, className, onImage }: {
  children: string; className?: string;
  /** E62-S01 (MV-4): this site's pictures become buttons that open the post's viewer at the src. */
  onImage?: (src: string) => void;
}) {
  if (isPlainText(children)) {
    const text = children.trim();
    return <div className={cn(MARKDOWN_CLASS, className)}>{text && <p><EmojiText>{text}</EmojiText></p>}</div>;
  }
  return (
    <Suspense fallback={<div className={cn(MARKDOWN_CLASS, "whitespace-pre-wrap", className)}>{children}</div>}>
      <Renderer className={className} onImage={onImage}>{children}</Renderer>
    </Suspense>
  );
}
