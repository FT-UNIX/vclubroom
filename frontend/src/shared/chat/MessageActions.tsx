import { CopyIcon, CornerUpLeftIcon, EllipsisIcon, FlagIcon, LinkIcon, type LucideIcon, PencilIcon, SmilePlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { SheetHandle } from "@/shared/ui/SheetHandle";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { QUICK_REACTIONS } from "@/shared/ui/ReactionBar";
import { ReactionPicker } from "@/shared/ui/ReactionPicker";
import { announce, reactionLine } from "@/shared/lib/announce";
import { copyText } from "@/shared/lib/copyText";

/**
 * What can be done with one message (E58-S03, AUDIT P-3). Each place passes only what it allows for this message and
 * this person; nothing is shown that can't be done.
 */
export type MessageActionSpec = {
  /** For screen readers: "Message from Carol Silva". */
  label: string;
  /** "Carol Silva" or "You": the sheet's quote of a long message. */
  author?: string;
  react?: { mine?: string[]; onToggle: (emoji: string, add: boolean) => void };
  onReply?: () => void;
  onEdit?: () => void;
  /** The text "Copy text" puts on the clipboard; nothing to copy hides it. */
  copyText?: string;
  /** Mine: goes at once with Undo. A moderator's: the place asks first. */
  onDelete?: () => void;
  deleteLabel?: string;
  onReport?: () => void;
  /** More, place-specific: "Remove as moderator". */
  more?: { label: string; icon: LucideIcon; onSelect: () => void; destructive?: boolean }[];
};

/** Held this long without moving, a touch opens the action sheet. */
const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 10;

const copy = (text: string, what = "Text") => copyText(text, what);

/**
 * The actions for one message row: a hover toolbar on desktop (React, Reply, Edit, and "…" for the rest), and on touch
 * a long-press sheet (quick reactions on top, then large rows). Spread `rowProps` on the row, and render `toolbar` and
 * `sheet` inside it.
 */
export function useMessageActions(spec: MessageActionSpec | undefined, time?: string) {
  // "Actions for message from Carol Silva, 02:41"
  const name = spec ? `Actions for ${spec.label.charAt(0).toLowerCase()}${spec.label.slice(1)}${time ? `, ${time}` : ""}` : "";
  const [sheet, setSheet] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const row = useRef<HTMLLIElement | null>(null);
  const [long, setLong] = useState(false);
  // PT-2 (E58-S13 design review): closing the sheet gives focus back to the message, not to the page. To what opened
  // it if that was in the message (the toolbar's More), else to the message's tab stop (a long press focuses nothing).
  const opener = useRef<HTMLElement | null>(null);
  const openSheet = () => { opener.current = document.activeElement as HTMLElement | null; setSheet(true); };
  const returnFocus = () => {
    // #1176: Reply put the cursor in the composer (and the keyboard up, on a phone): leave it there
    const now = document.activeElement as HTMLElement | null;
    if (now?.matches("[data-composer]")) return now;
    const before = opener.current;
    if (before?.isConnected && row.current?.contains(before)) return before;
    // with a mouse the toolbar's current button; on touch, where the toolbar isn't rendered, the button that opens the sheet
    const stops = [...(row.current?.querySelectorAll<HTMLElement>('[data-tool][tabindex="0"], [data-sheet-opener]') ?? [])];
    return stops.find((stop) => stop.getClientRects().length > 0) ?? stops[0] ?? null;
  };

  // The sheet says which message it's for: the row stays lit above the dim, scrolled clear of the sheet. A message
  // too tall for that gets a one-line quote at the top of the sheet instead.
  useEffect(() => {
    const li = row.current;
    if (!sheet || !li) return;
    const tall = li.offsetHeight > window.innerHeight * 0.4;
    setLong(tall);
    if (tall) return;
    let scroller: HTMLElement | null = li.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const content = scroller?.firstElementChild as HTMLElement | null;
    let pad = 0;
    let observer: ResizeObserver | undefined;
    const clear = () => {                                                  // the sheet can still grow after it opens
      const popup = document.querySelector<HTMLElement>("[data-slot=dialog-content][data-message-sheet]");
      if (!scroller || !content || !popup) return false;
      const overlap = li.getBoundingClientRect().bottom - (window.innerHeight - popup.offsetHeight) + 12;
      if (overlap > 1) {
        pad += overlap;
        content.style.paddingBottom = `${pad}px`;                          // room to scroll even the newest message up
        scroller.scrollTop += overlap;
      }
      return true;
    };
    const frame = requestAnimationFrame(() => {
      if (!clear() || typeof ResizeObserver === "undefined") return;
      observer = new ResizeObserver(() => clear());
      observer.observe(document.querySelector("[data-slot=dialog-content][data-message-sheet]")!);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      if (pad && content) content.style.paddingBottom = "";
    };
  }, [sheet]);

  const stop = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  // The click that ends a long press lands wherever the finger was, which by then may be a row of the sheet: swallow
  // that one click, wherever it goes, if it comes within a moment of lifting.
  const swallowNextClick = () => {
    const swallow = (event: MouseEvent) => { event.preventDefault(); event.stopPropagation(); };
    document.addEventListener("click", swallow, { capture: true, once: true });
    return () => document.removeEventListener("click", swallow, { capture: true });
  };
  const unswallow = useRef<() => void>(() => {});
  const lift = () => {
    stop();
    if (!fired.current) return;
    fired.current = false;
    const release = unswallow.current;
    window.setTimeout(release, 400);
  };

  const rowProps = spec ? {
    ref: row,
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.pointerType !== "touch") return;
      // PK-3 (#1176): anywhere on the row, pictures and links included (a tap still opens them). Only fields and
      // players keep their own long press.
      if ((event.target as Element).closest("input, textarea, video, audio, [role=dialog]")) return;
      fired.current = false;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        unswallow.current = swallowNextClick();
        start.current = null;
        navigator.vibrate?.(10);
        openSheet();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: ReactPointerEvent) => {
      const from = start.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > MOVE_TOLERANCE_PX) stop();
    },
    onPointerUp: lift,
    onPointerCancel: lift,
    // the browser's own long-press menu (and text selection) would cover the sheet
    onContextMenu: (event: React.MouseEvent) => { if (fired.current || start.current) event.preventDefault(); },
    // iOS: no link or picture preview of its own on a long press, which would cover the sheet (and never let it open)
    style: { WebkitTouchCallout: "none" } as const,

  } : {};

  return {
    rowProps,
    /** The sheet is open for this row: draw it above the dim. */
    lit: sheet && !long,
    toolbar: spec ? <MessageToolbar spec={spec} name={name} onOpenSheet={openSheet} /> : null,
    sheet: spec ? <MessageSheet spec={spec} name={name} open={sheet} onOpenChange={setSheet} quote={long} finalFocus={returnFocus} /> : null,
  };
}

const toolButton = "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring [&_svg]:size-4";

/**
 * Desktop: at the message's top right on hover or keyboard focus, and while its picker or menu is open. On touch it
 * stays hidden; a screen-reader user still gets one button that opens the sheet.
 */
/** Toggles my reaction and says what happened (R7F-5). */
function reactTo(spec: MessageActionSpec, emoji: string) {
  const add = !spec.react!.mine?.includes(emoji);
  spec.react!.onToggle(emoji, add);
  announce(reactionLine(emoji, add));
}

function MessageToolbar({ spec, name, onOpenSheet }: { spec: MessageActionSpec; name: string; onOpenSheet: () => void }) {
  const [picking, setPicking] = useState<"up" | "down" | false>(false);
  const [menu, setMenu] = useState(false);
  const reactButton = useRef<HTMLButtonElement>(null);
  const open = picking || menu;
  // One tab stop per message (design review): Tab lands on the current button, arrows and Home/End move inside.
  const [active, setActive] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const tools = () => [...(bar.current?.querySelectorAll<HTMLElement>("[data-tool]") ?? [])];
  let index = 0;
  const tool = () => {
    const i = index++;
    return { "data-tool": "", tabIndex: i === active ? 0 : -1, onFocus: () => setActive(i) };
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const all = tools();
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0) return;                                                   // in the picker: its own keys
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const to = (next + all.length) % all.length;
    setActive(to);
    all[to]?.focus();
  };
  const hasMore = !!spec.copyText || !!spec.onDelete || !!spec.onReport || !!spec.more?.length;
  return (
    <>
      <div ref={bar} role="toolbar" aria-label={name} aria-orientation="horizontal" data-open={open || undefined} onKeyDown={onKeyDown}
           // with a mouse it's always there for Tab (after the message), shown on hover or when focus is in the row
           className={cn("absolute -top-3.5 right-2 z-10 hidden rounded-lg border bg-card p-0.5 shadow-md pointer-fine:flex",
                         "pointer-fine:pointer-events-none pointer-fine:opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100",
                         open && "pointer-fine:pointer-events-auto pointer-fine:opacity-100")}>
        {spec.react && (
          <span className="relative">
            <button ref={reactButton} {...tool()} type="button" aria-label="React" aria-expanded={!!picking} className={toolButton}
                    // in the lower half of the screen it opens upward, so the chat's edge doesn't cut it off
                    onClick={(event) => {
                      const up = event.currentTarget.getBoundingClientRect().top > window.innerHeight / 2;
                      setPicking((p) => (p ? false : up ? "up" : "down"));
                    }}>
              <SmilePlusIcon aria-hidden="true" />
            </button>
            {picking && (
              <ReactionPicker autoFocus float={reactButton} anchor={reactButton} onClose={(how) => { setPicking(false); if (how === "escape") reactButton.current?.focus(); }}
                              onPick={(emoji) => { reactTo(spec, emoji); setPicking(false); reactButton.current?.focus(); }} />
            )}
          </span>
        )}
        {spec.onReply && (
          <button {...tool()} type="button" aria-label="Reply" onClick={spec.onReply} className={toolButton}><CornerUpLeftIcon aria-hidden="true" /></button>
        )}
        {spec.onEdit && (
          <button {...tool()} type="button" aria-label="Edit" onClick={spec.onEdit} className={toolButton}><PencilIcon aria-hidden="true" /></button>
        )}
        {hasMore && (
          <DropdownMenu open={menu} onOpenChange={setMenu}>
            <DropdownMenuTrigger {...tool()} aria-label="More actions" className={toolButton}><EllipsisIcon aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {spec.copyText && <DropdownMenuItem onClick={() => void copy(spec.copyText!)}><CopyIcon aria-hidden="true" /> Copy text</DropdownMenuItem>}
              {spec.onReport && <DropdownMenuItem onClick={spec.onReport}><FlagIcon aria-hidden="true" /> Report…</DropdownMenuItem>}   {/* opens a dialog, like Remove… */}
              {spec.more?.map((item) => (
                <DropdownMenuItem key={item.label} variant={item.destructive ? "destructive" : "default"} onClick={item.onSelect}>
                  <item.icon aria-hidden="true" /> {item.label}
                </DropdownMenuItem>
              ))}
              {spec.onDelete && (
                <>
                  {(spec.copyText || spec.onReport || !!spec.more?.length) && <DropdownMenuSeparator />}
                  <DropdownMenuItem variant="destructive" onClick={spec.onDelete}><Trash2Icon aria-hidden="true" /> {spec.deleteLabel ?? "Delete"}</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <button type="button" onClick={onOpenSheet} data-sheet-opener=""
              className="sr-only pointer-fine:hidden focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-2 focus-visible:rounded-md focus-visible:bg-card focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm">
        {name}
      </button>
    </>
  );
}

const sheetRow = "flex min-h-12 w-full items-center gap-3.5 px-5 text-left text-base outline-hidden hover:bg-muted focus-visible:bg-muted [&_svg]:size-5 [&_svg]:text-muted-foreground";

/** Touch: quick reactions on top (the full picker one tap further), then 48 px rows. Delete is last, in red. */
function MessageSheet({ spec, name, open, onOpenChange, quote, finalFocus }: {
  spec: MessageActionSpec; name: string; open: boolean; onOpenChange: (open: boolean) => void;
  /** Where focus goes when it closes (PT-2). */
  finalFocus: () => HTMLElement | null;
  /** The message is too tall to show lit above the sheet: quote it in one line. */
  quote: boolean;
}) {
  // PK-3: a message with a link offers it on its own (the first one)
  const link = spec.copyText?.match(/https?:\/\/[^\s<>"]+/)?.[0];
  const [full, setFull] = useState(false);
  const close = () => { onOpenChange(false); setFull(false); };
  const then = (action?: () => void) => () => { close(); action?.(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent showCloseButton={false} data-message-sheet="" finalFocus={finalFocus}
                     // dimmed, not blurred: the pressed message stays readable above it (mockup screen 3)
                     overlayClassName="bg-[rgb(5_6_14/0.55)] supports-backdrop-filter:backdrop-blur-none"
                     className="top-auto bottom-[var(--keyboard-inset,0px)] left-0 max-h-[calc(85dvh-var(--sa-top))] max-w-none translate-x-0 translate-y-0 gap-0 rounded-t-2xl rounded-b-none p-0 pt-2 pb-[max(1rem,var(--sa-bottom))] pl-[var(--sa-left)] pr-[var(--sa-right)] sm:max-w-none data-open:slide-in-from-bottom data-open:zoom-in-100 data-closed:slide-out-to-bottom data-closed:zoom-out-100">
        <DialogTitle className="sr-only">{name}</DialogTitle>
        {/* E58-S13 (PT-6): a visible Close, 44 px, beside the handle; Escape and tapping the dim close it too */}
        <div className="relative mb-1 flex h-11 items-start justify-center">
          <SheetHandle onClose={close} button={false} className="mt-0.5" />
          <DialogClose render={<Button variant="ghost" size="icon" aria-label="Close" className="absolute -top-1 right-2 size-11 text-muted-foreground" />}>
            <XIcon aria-hidden="true" className="size-5" />
          </DialogClose>
        </div>
        {quote && (
          <p className="truncate border-b px-5 pb-2 text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{spec.author ?? spec.label}</span>{spec.copyText && `: ${spec.copyText}`}
          </p>
        )}
        {spec.react && (full ? (
          <div className="flex justify-center border-b px-2 pb-2">
            <ReactionPicker className="border-0 shadow-none" onClose={() => setFull(false)}
                            onPick={(emoji) => { reactTo(spec, emoji); close(); }} />
          </div>
        ) : (
          <div role="group" aria-label="React" className="flex justify-around border-b px-3 pb-2">
            {QUICK_REACTIONS.slice(0, 5).map((emoji) => (
              <button key={emoji} type="button" aria-label={`React with ${emoji}`} aria-pressed={spec.react!.mine?.includes(emoji)}
                      onClick={then(() => reactTo(spec, emoji))}
                      className="flex size-12 items-center justify-center rounded-full text-2xl outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring aria-pressed:bg-duck-soft">
                {emoji}
              </button>
            ))}
            <button type="button" aria-label="More reactions" onClick={() => setFull(true)}
                    className="flex size-12 items-center justify-center rounded-full text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
              <SmilePlusIcon aria-hidden="true" className="size-6" />
            </button>
          </div>
        ))}
        <div className="py-1">
          {spec.onReply && <button type="button" onClick={then(spec.onReply)} className={sheetRow}><CornerUpLeftIcon aria-hidden="true" /> Reply</button>}
          {spec.copyText && <button type="button" onClick={then(() => void copy(spec.copyText!))} className={sheetRow}><CopyIcon aria-hidden="true" /> Copy text</button>}
          {link && <button type="button" onClick={then(() => void copy(link, "Link"))} className={sheetRow}><LinkIcon aria-hidden="true" /> Copy link</button>}
          {spec.onEdit && <button type="button" onClick={then(spec.onEdit)} className={sheetRow}><PencilIcon aria-hidden="true" /> Edit</button>}
          {spec.onReport && <button type="button" onClick={then(spec.onReport)} className={sheetRow}><FlagIcon aria-hidden="true" /> Report…</button>}
          {spec.more?.map((item) => (
            <button key={item.label} type="button" onClick={then(item.onSelect)}
                    className={cn(sheetRow, item.destructive && "text-destructive-ink [&_svg]:text-destructive-ink")}>
              <item.icon aria-hidden="true" /> {item.label}
            </button>
          ))}
          {spec.onDelete && (
            <button type="button" onClick={then(spec.onDelete)} className={cn(sheetRow, "text-destructive-ink [&_svg]:text-destructive-ink")}>
              <Trash2Icon aria-hidden="true" /> {spec.deleteLabel ?? "Delete"}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
