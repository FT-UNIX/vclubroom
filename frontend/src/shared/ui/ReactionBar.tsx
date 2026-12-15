import { SmilePlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "./hitArea";
import { lazyDialog } from "./lazyDialog";
import type { ReactionPickerWhenOpenProps } from "./ReactionPicker";
import { EmojiGlyph, isEmojiToken, useCustomEmoji, emojiToken } from "./customEmoji";
import { announce, reactionLine } from "@/shared/lib/announce";

// The size budget (E43-S15): the picker (quick picks, the place's own emoji, the full picker's shell) loads when "Add a
// reaction" is first pressed (or hovered, or focused); a feed shows only the counts. A picker that doesn't load says so
// in a toast and closes (lazyDialog, F1556-1).
const Picker = lazyDialog<ReactionPickerWhenOpenProps>(() => import("./ReactionPicker").then((m) => m.ReactionPickerWhenOpen));

/** Shown first in the picker (the old fixed set): one tap away. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "😮", "😢"];

/**
 * Reactions with any emoji (E32-S04): those used so far with their counts (mine highlighted; a click toggles mine), and
 * a button that opens quick picks plus the full emoji picker. Read-only targets only show the counts. In a chat
 * (E58-S03) there's no add button: reacting starts from the message's toolbar or its long-press sheet.
 */
export function ReactionBar({ counts, mine, onToggle, readOnly, quick = QUICK_REACTIONS, addButton = true }: {
  counts?: Record<string, number>;
  mine?: string[];
  onToggle: (emoji: string, add: boolean) => void;
  readOnly?: boolean;
  quick?: string[];
  addButton?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const myEmoji = new Set(mine);
  const toggle = (emoji: string, add: boolean) => { onToggle(emoji, add); announce(reactionLine(emoji, add)); };   // R7F-5
  const used = Object.entries(counts ?? {}).filter(([, n]) => n > 0);
  const set = useCustomEmoji();                                        // E39-S02: the place's own emoji
  const itemFor = (emoji: string) => (isEmojiToken(emoji) ? set?.items.find((e) => emojiToken(e.name) === emoji) : undefined);

  if ((readOnly || !addButton) && used.length === 0) return null;
  return (
    <div role="group" aria-label="Reactions" className="relative flex flex-wrap items-center gap-1 pointer-coarse:gap-3 pointer-coarse:py-2">
      {used.map(([emoji, n]) => (
        <button key={emoji} type="button" aria-pressed={myEmoji.has(emoji)} aria-label={`${emoji} ${n}`} disabled={readOnly}
                title={isEmojiToken(emoji) ? emoji : undefined}
                onClick={() => toggle(emoji, !myEmoji.has(emoji))}
                className={cn(
                  HIT_AREA_44, "inline-flex h-7 items-center justify-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors outline-hidden enabled:hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
                  myEmoji.has(emoji) && "border-primary/50 bg-primary/10",
                )}>
          {itemFor(emoji) ? <EmojiGlyph item={itemFor(emoji)!} className="size-4" />
            : <span aria-hidden="true" className={isEmojiToken(emoji) ? "font-mono text-xs" : "text-sm"}>{emoji}</span>}{n}
        </button>
      ))}
      {!readOnly && addButton && (
        <div className="relative">
          <button ref={addRef} type="button" aria-label="Add a reaction" aria-expanded={open} onClick={() => setOpen((o) => !o)}
                  onPointerEnter={() => void Picker.preload().catch(() => undefined)} onFocus={() => void Picker.preload().catch(() => undefined)}
                  className={cn(HIT_AREA_44, "inline-flex size-7 items-center justify-center rounded-full text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring")}>
            <SmilePlusIcon aria-hidden="true" className="size-4" />
          </button>
          <Picker.Dialog open={open} quick={quick} float={addRef} align="start" anchor={addRef} onClose={() => setOpen(false)}
                         onPick={(emoji) => { toggle(emoji, !myEmoji.has(emoji)); setOpen(false); }} />
        </div>
      )}
    </div>
  );
}

