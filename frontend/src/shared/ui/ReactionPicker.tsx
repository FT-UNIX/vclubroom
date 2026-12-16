import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SEARCH_FIELD } from "./input";
import { createPortal } from "react-dom";
import { cn } from "@/shared/lib/utils";
import { ClubAvatar } from "./ClubAvatar";
import { type CustomEmojiItem, type CustomEmojiSet, EmojiGlyph, isEmojiToken, recentEmoji, rememberEmoji, useCustomEmoji, emojiToken } from "./customEmoji";
import { QUICK_REACTIONS } from "./ReactionBar";
import { ErrorState } from "./ErrorState";
import { onDemand, retryWhenOnline } from "./onDemand";
import { useOnline } from "@/shared/lib/useOnline";

/**
 * The full picker is big: it loads the first time someone opens it. EF-4d+ (#1753): if its file can't come, the picker
 * stays open with its quick picks and says so in place of the full set; never the chat page's error page.
 */
const EmojiPicker = onDemand(() => import("emoji-picker-react").then((m) => m.default));

/** The full set didn't load: the shared compact failed state, or offline its own line, loading again once back. */
function FullSetFailed({ retry }: { retry: () => void }) {
  const online = useOnline();
  if (!online) {
    return <><p role="status" className="p-3 text-sm text-muted-foreground">You're offline. All emoji load when you're back.</p>{retryWhenOnline(retry)}</>;
  }
  return <div className="p-1"><ErrorState compact what="all emoji" onRetry={retry} /></div>;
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
  const placed = useFloat(float, panel, align, [full, tab]);
  // FV-4 (#1741): into the picker once it's placed: a floating one is hidden until then, and focus can't go into it
  const shown = placed?.visibility !== "hidden";
  const focused = useRef(false);
  useEffect(() => {
    if (!autoFocus || !shown || focused.current) return;
    const first = panel.current?.querySelector<HTMLElement>("[data-pick]") ?? panel.current?.querySelector<HTMLElement>("button");
    if (first) { first.focus(); focused.current = true; }
  }, [autoFocus, shown]);
  // FV-4: the quick picks are one stop for Tab; the arrow keys, Home and End move along them (roving tabindex)
  const [current, setCurrent] = useState(0);
  function rove(event: ReactKeyboardEvent<HTMLDivElement>) {
    const picks = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-pick]")];
    const at = picks.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1, ArrowDown: 1, ArrowUp: -1 }[event.key];
    const to = event.key === "Home" ? 0 : event.key === "End" ? picks.length - 1 : step === undefined ? -1 : (at + step + picks.length) % picks.length;
    if (to < 0) return;
    event.preventDefault();
    setCurrent(to);
    picks[to]?.focus();
  }

  function pick(emoji: string) {
    if (set) rememberEmoji(set.key, emoji);
    onPick(emoji, shift.current);
  }
  const verb = write ? "Insert" : "React with";

  const quickPicks = (
    <div role="toolbar" aria-label={write ? "Quick emoji" : "Quick reactions"} onKeyDown={rove} className="flex items-center gap-0.5">
      {quick.map((emoji, i) => (
        <button key={emoji} type="button" data-pick="" tabIndex={i === current ? 0 : -1} aria-label={`${verb} ${emoji}`} onClick={() => pick(emoji)}
                onFocus={() => setCurrent(i)}
                className="rounded-md px-1.5 py-1 text-lg outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{emoji}</button>
      ))}
      <button type="button" data-pick="" tabIndex={current === quick.length ? 0 : -1} onClick={() => setFull(true)} onFocus={() => setCurrent(quick.length)}
              className="rounded-md px-2 py-1 text-xs text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">More…</button>
    </div>
  );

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
        <EmojiPicker onEmojiClick={(data) => pick(data.emoji)} lazyLoadEmojis skinTonesDisabled={false}
                     previewConfig={{ showPreview: false }} width={width} height={360} autoFocusSearch={!inSheet}
                     // native emoji: nothing is fetched from another site (the CSP wouldn't allow it)
                     emojiStyle={"native" as never} theme={"auto" as never}
                     loading={<p className="p-4 text-sm text-muted-foreground">Loading emoji…</p>}
                     failed={(retry) => <>{quickPicks}<FullSetFailed retry={retry} /></>} />
      ) : quickPicks}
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
      <input type="search" {...SEARCH_FIELD} aria-label={`Search ${set.label} emoji`} placeholder="Search :name:" value={query} onChange={(e) => setQuery(e.target.value)}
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
