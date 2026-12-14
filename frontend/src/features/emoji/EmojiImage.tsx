import { useState } from "react";
import { cn } from "@/shared/lib/utils";
import type { Emoji } from "./api";
import { emojiToken } from "@/shared/ui/customEmoji";

/**
 * A custom emoji (E39): its name is the alt text and the hover title. Animated ones show their still poster when
 * `still` (reduced motion, or animation off), and play while hovered or focused.
 */
export function EmojiImage({ emoji, still = false, className }: { emoji: Emoji; still?: boolean; className?: string }) {
  const [active, setActive] = useState(false);
  const usePoster = emoji.animated && !!emoji.posterUrl && still && !active;
  return (
    <img src={usePoster ? emoji.posterUrl : emoji.url} alt={emojiToken(emoji.name)} title={emojiToken(emoji.name)} loading="lazy"
         className={cn("inline-block size-6 object-cover align-text-bottom", className)}
         onMouseEnter={() => setActive(true)} onMouseLeave={() => setActive(false)}
         onFocus={() => setActive(true)} onBlur={() => setActive(false)} />
  );
}
