// The Markdown renderer (react-markdown, GFM, sanitizing): about 30 KB, loaded only for a body that needs it (Markdown.tsx).
import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "@/shared/lib/utils";
import { EmojiText } from "./customEmoji";
import { isSameSite, MARKDOWN_CLASS } from "./Markdown";

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

/** E39-S02: after sanitizing, text outside code is wrapped so :name: can be drawn as the place's custom emoji. */
function rehypeEmojiText() {
  const walk = (node: HastNode) => {
    if (node.type === "element" && (node.tagName === "code" || node.tagName === "pre")) return;
    node.children = node.children?.map((child) => {
      if (child.type === "text" && child.value && /:[a-z0-9_]{2,32}:/.test(child.value)) {
        return { type: "element", tagName: "emoji-text", properties: {}, children: [child] };
      }
      walk(child);
      return child;
    });
  };
  return (tree: HastNode) => walk(tree);
}

const linkClass = "text-link underline underline-offset-4"; // E57-S07: never duck yellow (dark primary)


/**
 * Links in user content open in a new tab and pass no referrer or ranking (07-security §7). Images from this site are
 * sized to fit the post; others become a link to the image, named by its alt text.
 */
const components: Components & { "emoji-text"?: (props: { children?: React.ReactNode }) => React.ReactNode } = {
  "emoji-text": ({ children }) => <EmojiText>{String(children ?? "")}</EmojiText>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
      {children}
    </a>
  ),
  img: ({ src, alt }) => <PostImage src={src} alt={alt} />,
};

/** A picture in user content: this site's sized to fit, others a link named by the alt text. */
function PostImage({ src, alt }: { src?: unknown; alt?: string }) {
  if (typeof src !== "string" || !src) return null;
  if (isSameSite(src)) {
    return <img src={src} alt={alt ?? ""} loading="lazy" className="inline-block h-auto max-h-[28rem] max-w-full rounded-lg" />;
  }
  return (
    <a href={src} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
      {alt || src}
    </a>
  );
}

/** A Markdown excerpt as its words only (no ** or _), with the place's custom emoji drawn (E39-S02: feed excerpts). */
export function MarkdownWords({ children }: { children: string }) {
  return (
    <ReactMarkdown allowedElements={["emoji-text"]} unwrapDisallowed rehypePlugins={[rehypeEmojiText]} components={components as Components}>
      {children}
    </ReactMarkdown>
  );
}

/**
 * Renders user-written Markdown (posts, club descriptions), with GitHub's extensions: bare links, tables, task lists
 * and strikethrough. Raw HTML is never rendered, and rehype-sanitize strips anything unsafe that Markdown itself can
 * express (e.g. javascript: links).
 */
export function Markdown({ children, className, onImage }: {
  children: string; className?: string;
  /** E62-S01 (MV-4): this site's pictures become buttons that open the post's viewer at the src. */
  onImage?: (src: string) => void;
}) {
  const parts = useMemo(() => (onImage ? {
    ...components,
    img: ({ src, alt }: { src?: unknown; alt?: string }) => {
      if (typeof src !== "string" || !src || !isSameSite(src)) return <PostImage src={src} alt={alt} />;
      return (
        <button type="button" onClick={() => onImage(src)} aria-label={`Open picture: ${alt || "picture in the post"}`}
                className="inline-block cursor-zoom-in rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring">
          <img src={src} alt={alt ?? ""} loading="lazy" className="inline-block h-auto max-h-[28rem] max-w-full rounded-lg" />
        </button>
      );
    },
  } : components), [onImage]);
  return (
    <div
      className={cn(MARKDOWN_CLASS, className)}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize, rehypeEmojiText]} components={parts as Components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}