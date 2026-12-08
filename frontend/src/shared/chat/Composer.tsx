import { Loader2Icon, SendHorizontalIcon, SmilePlusIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { ReactionPicker } from "@/shared/ui/ReactionBar";

/** Enter, not while an input method is composing (there Enter confirms a character; Safari reports keyCode 229). */
export function isPlainEnter(event: KeyboardEvent) {
  return event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

/** The keys of every message field (E58-S04): Enter sends or saves, Shift+Enter is a new line, Esc cancels an edit. */
export function messageKeys(event: KeyboardEvent, { onEnter, onEscape }: { onEnter: () => void; onEscape?: () => void }) {
  if (isPlainEnter(event)) {
    event.preventDefault();
    onEnter();
    return true;
  }
  if (event.key === "Escape" && onEscape) {
    event.preventDefault();
    onEscape();
    return true;
  }
  return false;
}

/** Puts text at the field's caret (or over its selection), then the caret after it. */
export function insertAtCaret(field: HTMLTextAreaElement | HTMLInputElement | null, value: string, text: string, setValue: (next: string) => void) {
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? value.length;
  const next = value.slice(0, start) + text + value.slice(end);
  setValue(next);
  requestAnimationFrame(() => {
    field?.focus();
    field?.setSelectionRange(start + text.length, start + text.length);
  });
}

const iconButton = "inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";

/** The emoji button at the composer's right: quick picks, the full picker and the place's own emoji. */
export function EmojiButton({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="relative">
      <button ref={button} type="button" aria-label="Add an emoji" aria-expanded={open} onClick={() => setOpen((o) => !o)}
              className={cn(HIT_AREA_44, iconButton)}>
        <SmilePlusIcon aria-hidden="true" className="size-[18px]" />
      </button>
      {open && (
        <ReactionPicker autoFocus className="absolute right-0 bottom-full z-50 mb-2"
                        onClose={(how) => { setOpen(false); if (how === "escape") button.current?.focus(); }}
                        onPick={(emoji) => { setOpen(false); onPick(emoji.startsWith(":") ? `${emoji} ` : emoji); }} />
      )}
    </span>
  );
}

/**
 * The chat composer's frame (E58-S04, mockup): one bordered field holding the paperclip at the left, the text, the emoji
 * button and Send at the right, with attachment thumbnails above. Send turns primary only when there's something to
 * send. Put the borderless field (`COMPOSER_FIELD`) as children.
 */
export function ComposerFrame({ onSubmit, attach, tray, onEmoji, ready, waiting, above, below, children }: {
  onSubmit: () => void;
  /** The paperclip, from useChatAttachments. */
  attach?: ReactNode;
  /** The attachment thumbnails. */
  tray?: ReactNode;
  onEmoji?: (emoji: string) => void;
  ready: boolean;
  /** Uploads still running: Send waits, and says so. */
  waiting?: boolean;
  /** Over the field: the mention or emoji suggestions, "Replying to…". */
  above?: ReactNode;
  below?: ReactNode;
  children: ReactNode;
}) {
  return (
    <form className="relative" onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>
      {above}
      <div className="rounded-xl border border-input bg-background p-1.5 transition-colors focus-within:border-ring">
        {tray}
        <div className="flex items-end gap-1">
          {attach}
          <div className="min-w-0 flex-1">{children}</div>
          {onEmoji && <EmojiButton onPick={onEmoji} />}
          <button type="submit" disabled={!ready} aria-label="Send" aria-describedby={waiting ? "composer-waiting" : undefined}
                  className={cn(HIT_AREA_44, iconButton, "disabled:cursor-default",
                                ready ? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground" : "bg-muted")}>
            {waiting ? <Loader2Icon aria-hidden="true" className="size-[18px] animate-spin motion-reduce:animate-none" /> : <SendHorizontalIcon aria-hidden="true" className="size-[18px]" />}
          </button>
        </div>
      </div>
      {waiting && <p id="composer-waiting" className="mt-1 text-xs text-muted-foreground">Waiting for uploads</p>}
      {below}
    </form>
  );
}

/** The text field inside ComposerFrame: no border of its own, grows with its text up to a few lines. */
export const COMPOSER_FIELD = "min-h-9 max-h-40 resize-none border-0 bg-transparent px-1.5 py-2 shadow-none focus-visible:border-0 focus-visible:outline-none dark:bg-transparent";
