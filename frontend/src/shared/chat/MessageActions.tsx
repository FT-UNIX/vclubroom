import { CopyIcon, CornerUpLeftIcon, EllipsisIcon, FlagIcon, type LucideIcon, PencilIcon, SmilePlusIcon, Trash2Icon } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/shared/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { QUICK_REACTIONS, ReactionPicker } from "@/shared/ui/ReactionBar";

/**
 * What can be done with one message (E58-S03, AUDIT P-3). Each place passes only what it allows for this message and
 * this person; nothing is shown that can't be done.
 */
export type MessageActionSpec = {
  /** For screen readers: "Message from Carol Silva". */
  label: string;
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

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied.");
  } catch {
    toast.error("Couldn't copy it. Select the text instead.");
  }
}

/**
 * The actions for one message row: a hover toolbar on desktop (React, Reply, Edit, and "…" for the rest), and on touch
 * a long-press sheet (quick reactions on top, then large rows). Spread `rowProps` on the row, and render `toolbar` and
 * `sheet` inside it.
 */
export function useMessageActions(spec: MessageActionSpec | undefined) {
  const [sheet, setSheet] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const stop = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };

  const rowProps = spec ? {
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.pointerType !== "touch") return;
      // links, buttons, fields and players keep their own long-press
      if ((event.target as Element).closest("a, button, input, textarea, video, audio, [role=dialog]")) return;
      fired.current = false;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        start.current = null;
        navigator.vibrate?.(10);
        setSheet(true);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event: ReactPointerEvent) => {
      const from = start.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > MOVE_TOLERANCE_PX) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    // the browser's own long-press menu (and text selection) would cover the sheet
    onContextMenu: (event: React.MouseEvent) => { if (fired.current || start.current) event.preventDefault(); },
    onClickCapture: (event: React.MouseEvent) => {
      // the click that ends a long press; taps in the sheet bubble here too (React portals), and must go through
      if (!fired.current || !event.currentTarget.contains(event.target as Node)) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  } : {};

  return {
    rowProps,
    toolbar: spec ? <MessageToolbar spec={spec} onOpenSheet={() => setSheet(true)} /> : null,
    sheet: spec ? <MessageSheet spec={spec} open={sheet} onOpenChange={setSheet} /> : null,
  };
}

const toolButton = "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4";

/**
 * Desktop: at the message's top right on hover or keyboard focus, and while its picker or menu is open. On touch it
 * stays hidden; a screen-reader user still gets one button that opens the sheet.
 */
function MessageToolbar({ spec, onOpenSheet }: { spec: MessageActionSpec; onOpenSheet: () => void }) {
  const [picking, setPicking] = useState<"up" | "down" | false>(false);
  const [menu, setMenu] = useState(false);
  const open = picking || menu;
  const hasMore = !!spec.copyText || !!spec.onDelete || !!spec.onReport || !!spec.more?.length;
  return (
    <>
      <div role="toolbar" aria-label={`Actions: ${spec.label}`} data-open={open || undefined}
           className={cn("absolute -top-3.5 right-2 z-10 hidden rounded-lg border bg-card p-0.5 shadow-md pointer-fine:group-hover/row:flex pointer-fine:group-focus-within/row:flex",
                         open && "pointer-fine:flex")}>
        {spec.react && (
          <span className="relative">
            <button type="button" aria-label="React" aria-expanded={!!picking} className={toolButton}
                    // in the lower half of the screen it opens upward, so the chat's edge doesn't cut it off
                    onClick={(event) => {
                      const up = event.currentTarget.getBoundingClientRect().top > window.innerHeight / 2;
                      setPicking((p) => (p ? false : up ? "up" : "down"));
                    }}>
              <SmilePlusIcon aria-hidden="true" />
            </button>
            {picking && (
              <ReactionPicker autoFocus className={cn("absolute right-0 z-50", picking === "up" ? "bottom-full mb-1" : "top-full mt-1")} onClose={() => setPicking(false)}
                              onPick={(emoji) => { spec.react!.onToggle(emoji, !spec.react!.mine?.includes(emoji)); setPicking(false); }} />
            )}
          </span>
        )}
        {spec.onReply && (
          <button type="button" aria-label="Reply" onClick={spec.onReply} className={toolButton}><CornerUpLeftIcon aria-hidden="true" /></button>
        )}
        {spec.onEdit && (
          <button type="button" aria-label="Edit" onClick={spec.onEdit} className={toolButton}><PencilIcon aria-hidden="true" /></button>
        )}
        {hasMore && (
          <DropdownMenu open={menu} onOpenChange={setMenu}>
            <DropdownMenuTrigger aria-label="More actions" className={toolButton}><EllipsisIcon aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {spec.copyText && <DropdownMenuItem onClick={() => void copy(spec.copyText!)}><CopyIcon aria-hidden="true" /> Copy text</DropdownMenuItem>}
              {spec.onReport && <DropdownMenuItem onClick={spec.onReport}><FlagIcon aria-hidden="true" /> Report</DropdownMenuItem>}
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
      <button type="button" onClick={onOpenSheet}
              className="sr-only pointer-fine:hidden focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-2 focus-visible:rounded-md focus-visible:bg-card focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm">
        Actions: {spec.label}
      </button>
    </>
  );
}

const sheetRow = "flex min-h-12 w-full items-center gap-3.5 px-5 text-left text-base outline-none hover:bg-muted focus-visible:bg-muted [&_svg]:size-5 [&_svg]:text-muted-foreground";

/** Touch: quick reactions on top (the full picker one tap further), then 48 px rows. Delete is last, in red. */
function MessageSheet({ spec, open, onOpenChange }: { spec: MessageActionSpec; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [full, setFull] = useState(false);
  const close = () => { onOpenChange(false); setFull(false); };
  const then = (action?: () => void) => () => { close(); action?.(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent showCloseButton={false}
                     className="top-auto bottom-0 left-0 max-h-[85dvh] max-w-none translate-x-0 translate-y-0 gap-0 rounded-t-2xl rounded-b-none p-0 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-none data-open:slide-in-from-bottom data-open:zoom-in-100 data-closed:slide-out-to-bottom data-closed:zoom-out-100">
        <DialogTitle className="sr-only">Actions: {spec.label}</DialogTitle>
        <span aria-hidden="true" className="mx-auto mb-2 h-1.5 w-9 rounded-full bg-border" />
        {spec.react && (full ? (
          <div className="flex justify-center border-b px-2 pb-2">
            <ReactionPicker className="border-0 shadow-none" onClose={() => setFull(false)}
                            onPick={(emoji) => { spec.react!.onToggle(emoji, !spec.react!.mine?.includes(emoji)); close(); }} />
          </div>
        ) : (
          <div role="group" aria-label="React" className="flex justify-around border-b px-3 pb-2">
            {QUICK_REACTIONS.slice(0, 5).map((emoji) => (
              <button key={emoji} type="button" aria-label={`React with ${emoji}`} aria-pressed={spec.react!.mine?.includes(emoji)}
                      onClick={then(() => spec.react!.onToggle(emoji, !spec.react!.mine?.includes(emoji)))}
                      className="flex size-12 items-center justify-center rounded-full text-2xl outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-duck-soft">
                {emoji}
              </button>
            ))}
            <button type="button" aria-label="More reactions" onClick={() => setFull(true)}
                    className="flex size-12 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
              <SmilePlusIcon aria-hidden="true" className="size-6" />
            </button>
          </div>
        ))}
        <div className="py-1">
          {spec.onReply && <button type="button" onClick={then(spec.onReply)} className={sheetRow}><CornerUpLeftIcon aria-hidden="true" /> Reply</button>}
          {spec.copyText && <button type="button" onClick={then(() => void copy(spec.copyText!))} className={sheetRow}><CopyIcon aria-hidden="true" /> Copy text</button>}
          {spec.onEdit && <button type="button" onClick={then(spec.onEdit)} className={sheetRow}><PencilIcon aria-hidden="true" /> Edit</button>}
          {spec.onReport && <button type="button" onClick={then(spec.onReport)} className={sheetRow}><FlagIcon aria-hidden="true" /> Report</button>}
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
