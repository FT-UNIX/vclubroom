import { SmilePlusIcon } from "lucide-react";
import { type CSSProperties, lazy, type RefObject, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/shared/lib/utils";
import { ClubAvatar } from "./ClubAvatar";
import { HIT_AREA_44 } from "./hitArea";
import { type CustomEmojiItem, type CustomEmojiSet, EmojiGlyph, isEmojiToken, recentEmoji, rememberEmoji, useCustomEmoji, emojiToken } from "./customEmoji";
import { announce, reactionLine } from "@/shared/lib/announce";

/** The full picker is big: it loads the first time someone opens it. */
const EmojiPicker = lazy(() => import("emoji-picker-react"));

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
                  className={cn(HIT_AREA_44, "inline-flex size-7 items-center justify-center rounded-full text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring")}>
            <SmilePlusIcon aria-hidden="true" className="size-4" />
          </button>
          {open && (
            <ReactionPicker quick={quick} float={addRef} align="start" anchor={addRef} onClose={() => setOpen(false)}
                            onPick={(emoji) => { toggle(emoji, !myEmoji.has(emoji)); setOpen(false); }} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The reaction picker on its own (E58-S03: a message's toolbar and sheet open it too): quick picks, "More…" for the
 * full picker, and the place's own emoji in a tab. Escape or a click outside closes it.
 * With `write` (a composer, S04 design review) it's for writing, not reacting: the full picker straight away, and
 * `onPick` says whether Shift was held (the composer then keeps it open).
 */
export function ReactionPicker({ onPick, onClose, quick = QUICK_REACTIONS, className, autoFocus = false, write = false, anchor, width = 300, inSheet = false, float, align = "end" }: {
  onPick: (emoji: string, shift: boolean) => void; quick?: string[]; className?: string;
  /** Escape (focus goes back to the opener) or a click elsewhere. */
  onClose: (how: "escape" | "outside") => void;
  /** Opened from a toolbar button: focus the first quick pick. */
  autoFocus?: boolean;
  write?: boolean;
  /** The button that opens it: a press there isn't "outside" (the button itself toggles). */
  anchor?: RefObject<Element | null>;
  /** The full picker's width: a number of px, or "100%" in a sheet. */
  width?: number | string;
  /** Inside a sheet that's already the dialog: a plain group. */
  inSheet?: boolean;
  /**
   * TL-10 (#1089): float over the page from this button, never cut by a chat's frame or its scrolling list: drawn at
   * the end of the page, above the button when there's room there, else below, kept inside the screen.
   */
  float?: RefObject<Element | null>;
  /** Which edge of the button a floating picker lines up with. */
  align?: "start" | "end";
}) {
  const [full, setFull] = useState(write);
  const shift = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const set = useCustomEmoji();                                        // E39-S02: the place's own emoji
  const custom = set && set.items.length > 0 ? set : null;
  const [tab, setTab] = useState<"custom" | "standard">("custom");
  const latestClose = useRef(onClose);
  useEffect(() => { latestClose.current = onClose; });

  useEffect(() => {
    // P1089-1: pointerdown, as iOS Safari sends no mousedown for a tap on something that isn't clickable
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !anchor?.current?.contains(event.target as Node)) latestClose.current("outside");
    };
    // PT-33: Escape closes this, the innermost layer, and nothing under it (a sheet or dialog it's in stays open)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      latestClose.current("escape");
    };
    const track = (event: KeyboardEvent | MouseEvent) => { shift.current = event.shiftKey; };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("keydown", track, true);
    document.addEventListener("keyup", track, true);
    document.addEventListener("click", track, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("keydown", track, true);
      document.removeEventListener("keyup", track, true);
      document.removeEventListener("click", track, true);
    };
  }, [anchor]);
  useEffect(() => {
    if (autoFocus) panel.current?.querySelector<HTMLElement>("button")?.focus();
  }, [autoFocus]);
  const placed = useFloat(float, panel, align, [full, tab]);

  function pick(emoji: string) {
    if (set) rememberEmoji(set.key, emoji);
    onPick(emoji, shift.current);
  }
  const verb = write ? "Insert" : "React with";

  const body = (
    <div ref={panel} role={inSheet ? "group" : "dialog"} aria-label={write ? "Pick an emoji" : "Pick a reaction"} style={placed}
         className={cn("rounded-xl border bg-popover p-1 shadow-lg", float ? "fixed z-50 max-w-[calc(100vw-1rem)]" : className)}>
      {custom && (
        <div role="tablist" aria-label="Emoji sets" className="mb-1 flex gap-1 border-b pb-1">
          <button type="button" role="tab" aria-label={custom.label} aria-selected={tab === "custom"} onClick={() => setTab("custom")}
                  className={cn("flex max-w-40 items-center gap-1.5 rounded-md px-2 py-1 text-xs", tab === "custom" ? "bg-muted font-medium" : "hover:bg-muted")}>
            <span className="inline-flex size-5 shrink-0 overflow-hidden rounded [&_[data-slot=avatar]]:size-5"><ClubAvatar name={custom.label} url={custom.iconUrl} size="sm" /></span><span className="truncate">{custom.label}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === "standard"} onClick={() => setTab("standard")}
                  className={cn("rounded-md px-2 py-1 text-xs", tab === "standard" ? "bg-muted font-medium" : "hover:bg-muted")}>Standard</button>
        </div>
      )}
      {custom && tab === "custom" ? (
        <CustomEmojiPanel set={custom} onPick={pick} verb={verb} />
      ) : full ? (
        <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading emoji…</p>}>
          <EmojiPicker onEmojiClick={(data) => pick(data.emoji)} lazyLoadEmojis skinTonesDisabled={false}
                       previewConfig={{ showPreview: false }} width={width} height={360} autoFocusSearch={!inSheet}
                       // native emoji: nothing is fetched from another site (the CSP wouldn't allow it)
                       emojiStyle={"native" as never} theme={"auto" as never} />
        </Suspense>
      ) : (
        <div className="flex items-center gap-0.5">
          {quick.map((emoji) => (
            <button key={emoji} type="button" aria-label={`${verb} ${emoji}`} onClick={() => pick(emoji)}
                    className="rounded-md px-1.5 py-1 text-lg hover:bg-muted">{emoji}</button>
          ))}
          <button type="button" onClick={() => setFull(true)}
                  className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted">More…</button>
        </div>
      )}
    </div>
  );
  return float && typeof document !== "undefined" ? createPortal(body, document.body) : body;
}

/** Where a floating picker goes: fixed to the screen next to its button, re-placed as it grows or the page moves. */
function useFloat(from: RefObject<Element | null> | undefined, panel: RefObject<HTMLDivElement | null>, align: "start" | "end",
                  changes: unknown[]): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(from ? { visibility: "hidden", top: 0, left: 0 } : undefined);
  useLayoutEffect(() => {
    if (!from) return;
    const place = () => {
      const button = from.current?.getBoundingClientRect();
      const box = panel.current;
      if (!button || !box) return;
      const margin = 8;
      const screen = window.visualViewport?.height ?? window.innerHeight;
      const above = button.top - margin - 4, below = screen - button.bottom - margin - 4;
      const up = box.offsetHeight <= above || above > below;
      const room = Math.max(120, up ? above : below);
      const height = Math.min(box.offsetHeight, room);
      const left = Math.min(Math.max(margin, align === "end" ? button.right - box.offsetWidth : button.left), window.innerWidth - box.offsetWidth - margin);
      setStyle({ top: up ? button.top - 4 - height : button.bottom + 4, left: Math.max(margin, left), maxHeight: room, overflowY: "auto" });
    };
    place();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (panel.current) resized?.observe(panel.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      resized?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-placed when the picker's content changes
  }, [from, panel, align, ...changes]);
  return style;
}

/** The place's own emoji (E39-S02): search by :name:, what I used lately on top, then the whole set. */
function CustomEmojiPanel({ set, onPick, verb }: { set: CustomEmojiSet; onPick: (emoji: string) => void; verb: string }) {
  const [query, setQuery] = useState("");
  const q = query.toLowerCase().replace(/:/g, "").trim();
  const recent = recentEmoji(set.key);
  const recentItems = q ? [] : recent.slice(0, 8);
  const matches = set.items.filter((e) => !q || e.name.includes(q));
  const itemFor = (emoji: string) => set.items.find((e) => emojiToken(e.name) === emoji);
  const cell = "flex size-9 items-center justify-center rounded-md outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";
  const glyph = (item: CustomEmojiItem) => (
    <button key={item.id} type="button" aria-label={`${verb} ${emojiToken(item.name)}`} onClick={() => onPick(emojiToken(item.name))} className={cell}>
      <EmojiGlyph item={item} className="size-6" />
    </button>
  );
  return (
    <div role="tabpanel" aria-label={set.label} className="w-72 space-y-2 p-1">
      <input type="search" aria-label={`Search ${set.label} emoji`} placeholder="Search :name:" value={query} onChange={(e) => setQuery(e.target.value)}
             className="h-8 w-full rounded-md border bg-transparent px-2 text-sm outline-hidden placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" />
      {recentItems.length > 0 && (
        <div>
          <p className="px-1 text-xs text-muted-foreground">Recently used</p>
          <div className="flex flex-wrap">
            {recentItems.map((emoji) => {
              const item = itemFor(emoji);
              if (item) return glyph(item);
              if (isEmojiToken(emoji)) return null;                          // removed since
              return <button key={emoji} type="button" aria-label={`${verb} ${emoji}`} onClick={() => onPick(emoji)} className={cn(cell, "text-lg")}>{emoji}</button>;
            })}
          </div>
        </div>
      )}
      <div className="flex max-h-48 flex-wrap overflow-y-auto">
        {matches.map(glyph)}
        {matches.length === 0 && <p className="p-2 text-sm text-muted-foreground">No emoji called that.</p>}
      </div>
    </div>
  );
}
