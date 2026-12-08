import { Fragment } from "react";
import { EmojiText } from "./customEmoji";

const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;
const TRAILING = /[.,;:!?)\]}'"]+$/;                 // sentence punctuation after a link isn't part of it

/**
 * Plain text (chat messages) with its http(s) links clickable, and the place's custom emoji drawn (E39-S02). The text is never parsed as Markdown or HTML: only
 * links become elements, opening in a new tab with no referrer or ranking (07-security §7).
 */
export function LinkedText({ children }: { children: string }) {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const match of children.matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING, "");
    const start = match.index;
    if (start > last) parts.push(<EmojiText>{children.slice(last, start)}</EmojiText>);
    parts.push(
      <a key={start} href={url} target="_blank" rel="noopener noreferrer nofollow" className="text-link underline underline-offset-4">
        {url}
      </a>,
    );
    last = start + url.length;
  }
  if (last < children.length) parts.push(<EmojiText>{children.slice(last)}</EmojiText>);
  return <>{parts.map((part, i) => <Fragment key={i}>{part}</Fragment>)}</>;
}
