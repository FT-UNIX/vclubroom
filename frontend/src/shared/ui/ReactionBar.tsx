import { SmilePlusIcon } from "lucide-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "./hitArea";
import { Button } from "./button";
import type { ReactionPicker as EagerPicker } from "./ReactionPicker";
import { noteStaleCode, whyLoadFailed } from "@/shared/lib/appUpdate";
import { EmojiGlyph, isEmojiToken, useCustomEmoji, emojiToken } from "./customEmoji";
import { announce, reactionLine } from "@/shared/lib/announce";

// The size budget (E43-S15): the picker (quick picks, the place's own emoji, the full picker's shell) loads when "Add a
// reaction" is first pressed (or hovered, or focused); a feed shows only the counts
type PickerProps = Parameters<typeof EagerPicker>[0];
let loadedPicker: ComponentType<PickerProps> | undefined;
let importPicker: () => Promise<{ ReactionPicker: ComponentType<PickerProps> }> = () => import("./ReactionPicker");
let loading: Promise<ComponentType<PickerProps>> | undefined;
const loadPicker = () => (loading ??= importPicker().then((m) => { loadedPicker = m.ReactionPicker; return m.ReactionPicker; },
  (error: unknown) => { loading = undefined; throw error; }));      // the next try loads again
const preloadPicker = () => { void loadPicker().catch(() => undefined); };

/** For tests: how the picker's code is fetched, and forgetting what was loaded. */
export function setPickerImportForTests(next: typeof importPicker) {
  importPicker = next;
  loadedPicker = undefined;
  loading = undefined;
}

/**
 * The picker once its code is in. EP spec: one that doesn't load stays open and says so inside it, with Try again
 * ("You're offline…" when offline, said by the app's banner too, so not an alert then); Escape or a press elsewhere
 * closes it as it would the picker.
 */
function LazyPicker({ open, ...props }: PickerProps & { open: boolean }) {
  const [Picker, setPicker] = useState<ComponentType<PickerProps> | undefined>(() => loadedPicker);
  const [failed, setFailed] = useState<"offline" | "other" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const { onClose, anchor } = props;
  useEffect(() => {
    if (!open || Picker) return;
    let live = true;
    loadPicker().then((loaded) => { if (live) setPicker(() => loaded); }, (error: unknown) => {
      // P1699-3: the update bar only when the server's version really changed; the picker's line says the rest
      void whyLoadFailed(error).then((why) => {
        if (!live) return;
        if (why === "stale") noteStaleCode();
        setFailed(why === "offline" ? "offline" : "other");
      });
    });
    return () => { live = false; };
  }, [open, Picker, attempt]);
  useEffect(() => {
    if (!open || Picker || !failed) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !anchor?.current?.contains(target)) onClose("outside");
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, Picker, failed, onClose, anchor]);
  if (!open) return null;
  if (Picker) return <Picker {...props} />;
  if (!failed) return null;                                          // preloaded on hover and focus: rarely seen
  return (
    <div ref={box} role="dialog" aria-label="Pick a reaction"
         onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose("escape"); } }}
         className="absolute top-full left-0 z-50 mt-1 w-64 space-y-2 rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-md">
      <p role={failed === "offline" ? undefined : "alert"}>
        {failed === "offline" ? "You're offline. Try again when you're back." : "Emoji couldn't load. Check your connection."}
      </p>
      <Button variant="outline" size="sm" onClick={() => { setFailed(null); setAttempt((n) => n + 1); }}>Try again</Button>
    </div>
  );
}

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
  const groupRef = useRef<HTMLDivElement>(null);
  const chipFor = (emoji: string) =>
    [...(groupRef.current?.querySelectorAll<HTMLElement>("[data-emoji]") ?? [])].find((el) => el.dataset.emoji === emoji);
  // 1868-1, 68-1 (#1868): after a pick, focus goes to that reaction's chip, never the page. The count comes back from
  // the server (about 100 ms on Community), so until the chip is drawn focus waits on Add a reaction and the pick stays
  // pending: the chip takes focus when it appears, unless focus has moved on, and the pending pick lapses after 5 s
  const pending = useRef<{ emoji: string; until: number } | null>(null);
  const focusAfterPick = (emoji: string, added: boolean) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const chip = chipFor(emoji);
    if (chip) { chip.focus(); return; }
    addRef.current?.focus();
    if (added) pending.current = { emoji, until: Date.now() + 5000 };
  }));
  // 68-2: the focused chip leaving (its own Enter took it to 0, or a pick toggled it off) would drop focus to the page:
  // it goes to Add a reaction, or in a chat (no Add) to the next chip, else the one before, else the message's React
  const focusedChip = useRef<{ emoji: string; row: Element | null } | null>(null);
  const shown = useRef<string[]>([]);
  const myEmoji = new Set(mine);
  const toggle = (emoji: string, add: boolean) => { onToggle(emoji, add); announce(reactionLine(emoji, add)); };   // R7F-5
  const used = Object.entries(counts ?? {}).filter(([, n]) => n > 0);
  const set = useCustomEmoji();                                        // E39-S02: the place's own emoji
  const itemFor = (emoji: string) => (isEmojiToken(emoji) ? set?.items.find((e) => emojiToken(e.name) === emoji) : undefined);

  const order = used.map(([emoji]) => emoji).join("\u0000");
  useLayoutEffect(() => {
    const now = order ? order.split("\u0000") : [];
    const wait = pending.current;
    if (wait) {
      const chip = chipFor(wait.emoji);
      if (Date.now() > wait.until || document.activeElement !== addRef.current) pending.current = null;
      else if (chip) { pending.current = null; chip.focus(); }
    }
    const gone = focusedChip.current;
    if (gone && !now.includes(gone.emoji)) {
      focusedChip.current = null;
      const active = document.activeElement;
      if (!active || active === document.body) {
        const at = shown.current.indexOf(gone.emoji);
        const chips = [...(groupRef.current?.querySelectorAll<HTMLElement>("[data-emoji]") ?? [])];
        const react = gone.row?.querySelector<HTMLElement>('[role="toolbar"] button[aria-label="React"]');
        const to = addRef.current ?? chips[at] ?? chips[at - 1] ?? react;
        to?.focus();
      }
    }
    shown.current = now;
  }, [order]);

  if ((readOnly || !addButton) && used.length === 0) return null;
  return (
    <div ref={groupRef} role="group" aria-label="Reactions" className="relative flex flex-wrap items-center gap-1 any-pointer-coarse:gap-x-3 any-pointer-coarse:gap-y-4 any-pointer-coarse:py-2">
      {used.map(([emoji, n]) => (
        <button key={emoji} type="button" data-emoji={emoji} aria-pressed={myEmoji.has(emoji)} aria-label={`${emoji} ${n}`} disabled={readOnly}
                title={isEmojiToken(emoji) ? emoji : undefined}
                onClick={() => toggle(emoji, !myEmoji.has(emoji))}
                onFocus={(event) => { focusedChip.current = { emoji, row: event.currentTarget.closest("li, article") }; }}
                onBlur={(event) => {
                  // a real move elsewhere forgets it; a chip taken out of the page keeps it for the effect above
                  const chip = event.currentTarget;
                  if (event.relatedTarget) { if (focusedChip.current?.emoji === emoji) focusedChip.current = null; return; }
                  requestAnimationFrame(() => { if (chip.isConnected && focusedChip.current?.emoji === emoji) focusedChip.current = null; });
                }}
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
                  onBlur={() => { pending.current = null; }}
                  onPointerEnter={preloadPicker} onFocus={preloadPicker}
                  className={cn(HIT_AREA_44, "inline-flex size-7 items-center justify-center rounded-full text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring")}>
            <SmilePlusIcon aria-hidden="true" className="size-4" />
          </button>
          {/* CE-1 (#1868): the picker floats in a portal (#658), so focus goes into it, and Esc brings it back to Add a reaction */}
          <LazyPicker open={open} quick={quick} float={addRef} align="start" anchor={addRef} autoFocus
                      onClose={(how) => { setOpen(false); if (how === "escape") addRef.current?.focus(); }}
                      onPick={(emoji) => { const add = !myEmoji.has(emoji); toggle(emoji, add); setOpen(false); focusAfterPick(emoji, add); }} />
        </div>
      )}
    </div>
  );
}

