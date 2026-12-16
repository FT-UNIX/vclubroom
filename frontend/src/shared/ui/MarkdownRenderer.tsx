// The Markdown renderer (react-markdown, GFM, sanitizing): about 30 KB, loaded only for a body that needs it (Markdown.tsx).
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { cn } from "@/shared/lib/utils";
import { Link } from "@/shared/navigation";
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
 * Links in user content to other sites open in a new tab and pass no referrer or ranking (07-security §7). Links to
 * Clubroom's own pages open in the same tab, as the app moves (#1176): a new tab per club or event link left phones with
 * piles of tabs. Images from this site are sized to fit the post; others become a link to the image, named by its alt text.
 */
/**
 * F1360-1: code or a table that's wider than the post scrolls sideways, and only then takes focus (a group with its
 * name and the focus ring), so a post with five short snippets doesn't add five stops and landmarks.
 */
function Scrollable({ as: Tag, label, className, children }: { as: "pre" | "div"; label: string; className?: string; children?: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const check = () => setOverflows(element.scrollWidth > element.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const focusable = overflows ? { tabIndex: 0, role: "group", "aria-label": label } : {};
  return (
    <Tag ref={ref as never} {...focusable}
         className={cn(className, "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring outline-hidden")}>
      {children}
    </Tag>
  );
}

/**
 * #1836 (R8C-23): each paragraph, item, quote and heading takes its own direction from its first letters, so an Arabic
 * paragraph after an English one reads right to left (the wrapper's dir="auto" decides only from the first).
 */
function ownDirection<T extends "p" | "li" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6">(Tag: T) {
  // react-markdown also passes its syntax-tree node: not an attribute, so it stays off the element (as nestedHeadings)
  return (props: React.ComponentProps<T> & { node?: unknown }) => {
    const { node, ...rest } = props;
    void node;
    const Element = Tag as React.ElementType;
    return <Element dir="auto" {...rest} />;
  };
}

const components: Components & { "emoji-text"?: (props: { children?: React.ReactNode }) => React.ReactNode } = {
  "emoji-text": ({ children }) => <EmojiText>{String(children ?? "")}</EmojiText>,
  p: ownDirection("p"),
  li: ownDirection("li"),
  blockquote: ownDirection("blockquote"),
  h1: ownDirection("h1"), h2: ownDirection("h2"), h3: ownDirection("h3"), h4: ownDirection("h4"), h5: ownDirection("h5"), h6: ownDirection("h6"),
  a: ({ href, children }) => {
    const own = typeof href === "string" ? ownPage(href) : null;
    if (own) return <Link to={own} className={linkClass}>{children}</Link>;
    return (
      <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
        {children}
      </a>
    );
  },
  img: ({ src, alt }) => <PostImage src={src} alt={alt} />,
  // PH-2 (#1360): wide code and tables scroll sideways; a keyboard (Safari) can only scroll what takes focus
  pre: ({ children }) => <Scrollable as="pre" label="Code">{children}</Scrollable>,
  // PT-28: code is never translated
  code: ({ children, className }) => <code translate="no" className={className}>{children}</code>,
  table: ({ children }) => <Scrollable as="div" label="Table" className="max-w-full overflow-x-auto rounded"><table>{children}</table></Scrollable>,
};

/**
 * The app path of a link to one of Clubroom's pages, or null: another site, a file (uploads, the API, feeds open as
 * themselves), or something that isn't a page.
 */
export function ownPage(href: string): string | null {
  if (!isSameSite(href)) return null;
  let url: URL;
  try { url = new URL(href, window.location.href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || /^\/(api|assets|media-private|media-public|ical|_next|_vc|connect|login|oauth2|internal|swagger-ui|v3|ws|userinfo|\.well-known)(\/|$)/.test(url.pathname)) return null;
  if (/\.[a-z0-9]{2,5}$/i.test(url.pathname)) return null;
  return url.pathname + url.search + url.hash;
}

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

/** h1…h6 rendered `by` levels lower (at most h6), all semibold: a demoted # shouldn't outweigh the heading above it. */
function nestedHeadings(by: number) {
  return Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => {
    const Tag = `h${Math.min(6, level + by)}` as "h6";
    const size = level <= 2 ? "text-base font-semibold" : "font-semibold";
    // react-markdown also passes its syntax-tree node: not an attribute, so it stays off the element
    return [`h${level}`, ({ className, ...props }: React.ComponentProps<"h1"> & { node?: unknown }) => {
      delete props.node;
      return <Tag dir="auto" className={cn(size, className)} {...props} />;   // #1836: its own direction
    }];
  }));
}

/**
 * Renders user-written Markdown (posts, club descriptions), with GitHub's extensions: bare links, tables, task lists
 * and strikethrough. Raw HTML is never rendered, and rehype-sanitize strips anything unsafe that Markdown itself can
 * express (e.g. javascript: links).
 */
export function Markdown({ children, className, onImage, headingsBelow = 0, pictureAlt }: {
  children: string; className?: string;
  /** E62-S01 (MV-4): this site's pictures become buttons that open the post's viewer at the src. */
  onImage?: (src: string) => void;
  /** #1678 (MD-1): the alt of a picture in the text that has none of its own. */
  pictureAlt?: string;
  /** The level of the heading the text sits under: its # becomes the next level down, so the outline stays in order. */
  headingsBelow?: number;
}) {
  const withImages = useMemo(() => (onImage || pictureAlt ? {
    ...components,
    img: ({ src, alt: own }: { src?: unknown; alt?: string }) => {
      const alt = own || pictureAlt;
      if (typeof src !== "string" || !src || !isSameSite(src) || !onImage) return <PostImage src={src} alt={alt} />;
      return (
        <button type="button" onClick={() => onImage(src)} aria-label={`Open picture: ${alt || "picture in the post"}`}
                className="inline-block cursor-zoom-in rounded-lg outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
          <img src={src} alt={alt ?? ""} loading="lazy" className="inline-block h-auto max-h-[28rem] max-w-full rounded-lg" />
        </button>
      );
    },
  } : components), [onImage, pictureAlt]);
  const parts = useMemo(() => (headingsBelow ? { ...withImages, ...nestedHeadings(headingsBelow) } : withImages), [withImages, headingsBelow]);
  return (
    <div dir="auto" className={cn(MARKDOWN_CLASS, className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeSanitize, rehypeEmojiText]} components={parts as Components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}