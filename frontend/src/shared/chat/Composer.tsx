import { Loader2Icon, SendHorizontalIcon, SmilePlusIcon } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { BottomSheet } from "@/shared/ui/BottomSheet";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { ReactionPicker } from "@/shared/ui/ReactionPicker";

/** Apple devices, where the shortcut is ⌘E and Ctrl+E means end of line. */
export const appleKeys = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** R7F-10: what the emoji shortcut is called here, Cmd+E on Apple devices (AO-2, PT-11). */
const EMOJI_SHORTCUT = appleKeys() ? "Meta+E" : "Control+E";

/** The emoji popover's height with its search and tabs: less room above the button than this, and it's a sheet. */
const POPOVER_ROOM_PX = 440;

/** Enter, not while an input method is composing (there Enter confirms a character; Safari reports keyCode 229). */
export function isPlainEnter(event: KeyboardEvent) {
  return event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

/**
 * Whether the on-screen keyboard is up (MS-5): a touch screen, and the keyboard covering the page (iOS: the visual
 * viewport shrinks under it) or the window much shorter than the screen (Android resizes the page for it). A hardware
 * keyboard on an iPad or a Chromebook shows no on-screen keyboard, so this stays false there.
 */
export function onScreenKeyboard(): boolean {
  if (typeof window === "undefined" || !window.matchMedia?.("(pointer: coarse)").matches) return false;
  const vv = window.visualViewport;
  const covered = vv ? window.innerHeight - vv.height - vv.offsetTop : 0;
  return covered > 80 || window.innerHeight < window.screen.height * 0.7;
}

/**
 * The keys of every message field (E58-S04): Enter sends or saves, Shift+Enter is a new line, Esc cancels an edit.
 * MS-5 (#1176): on a phone's own keyboard Return is a new line and the Send button sends, as in every phone app.
 */
export function messageKeys(event: KeyboardEvent, { onEnter, onEscape }: { onEnter: () => void; onEscape?: () => void }) {
  if (isPlainEnter(event) && !onScreenKeyboard()) {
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

/**
 * Puts text at the field's caret (or over its selection), then the caret after it. `focus: false` leaves focus where it
 * is (the emoji picker, kept open with Shift) but still moves the caret, so the next emoji goes after this one.
 */
export function insertAtCaret(field: HTMLTextAreaElement | HTMLInputElement | null, value: string, text: string, setValue: (next: string) => void,
                              { focus = true }: { focus?: boolean } = {}) {
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? value.length;
  const next = value.slice(0, start) + text + value.slice(end);
  setValue(next);
  requestAnimationFrame(() => {
    if (focus) field?.focus();
    field?.setSelectionRange(start + text.length, start + text.length);
  });
}

// PW-72 (#1074): 44 px on touch, so neighbouring buttons' hit areas don't overlap (a tap meant for Send opened emoji)
// P1723-1: at large text the buttons stop at 48 px (rem sizes reached 88 px at 200%)
const iconButton = "inline-flex size-9 pointer-coarse:size-11 large-text:max-h-[48px] large-text:max-w-[48px] shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

export type EmojiInsert = (emoji: string, options: { focus: boolean }) => void;

/**
 * Ctrl+E (⌘E on Apple devices) opens the composer's emoji picker. Only the platform's own key: on a Mac, Ctrl+E is the
 * text field's end of line and keeps that meaning.
 */
export function isEmojiShortcut(event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">, apple = appleKeys()) {
  const modifier = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "e";
}

/**
 * The chat composer's frame (E58-S04, mockup): one bordered field holding the paperclip at the left, the text, the emoji
 * button and Send at the right, with attachment thumbnails above. Send turns primary only when there's something to
 * send. Put the borderless field (`COMPOSER_FIELD`) as children.
 *
 * The emoji button (design review) opens the full picker for writing: a popover above the whole composer on a desktop,
 * so it never covers the thumbnails or the text, and a bottom sheet on phones. Ctrl+E opens it too. A pick goes in at
 * the caret and closes it, unless Shift is held.
 */
export function ComposerFrame({ onSubmit, attach, tray, onEmoji, ready, waiting, above, below, children }: {
  onSubmit: () => void;
  /** The paperclip, from useChatAttachments. */
  attach?: ReactNode;
  /** The attachment thumbnails. */
  tray?: ReactNode;
  onEmoji?: EmojiInsert;
  ready: boolean;
  /** Uploads still running: Send waits, and says so. */
  waiting?: boolean;
  /** Over the field: the mention or emoji suggestions, "Replying to…". */
  above?: ReactNode;
  below?: ReactNode;
  children: ReactNode;
}) {
  const [picker, setPicker] = useState<"popover" | "sheet" | null>(null);
  const fieldBox = useRef<HTMLDivElement>(null);
  const sendPressedWhileTyping = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const field = () => fieldBox.current?.querySelector<HTMLElement>("textarea, input");

  function open() {
    // TL-10 (#1089): the popover opens above the button, inside the chat's frame; where it wouldn't fit there (a
    // short screen, 200% zoom, a chat scrolled low) it's the sheet, as on touch
    const box = button.current?.getBoundingClientRect();
    const room = box && box.height > 0 ? box.top : Infinity;       // no layout (not drawn yet): assume room
    const touch = !!window.matchMedia?.("(pointer: coarse)").matches;
    setPicker(touch || room < POPOVER_ROOM_PX ? "sheet" : "popover");
  }
  function close(how: "escape" | "outside" | "picked") {
    setPicker(null);
    if (how === "escape") field()?.focus();                       // back to writing
  }
  function pick(emoji: string, shift: boolean) {
    const keepOpen = shift && picker === "popover";
    onEmoji?.(emoji.startsWith(":") ? `${emoji} ` : emoji, { focus: !keepOpen });
    if (!keepOpen) close("picked");
  }

  return (
    <form className="relative" onSubmit={(event: FormEvent) => {
            event.preventDefault();
            const typing = fieldBox.current?.contains(document.activeElement) || sendPressedWhileTyping.current;
            sendPressedWhileTyping.current = false;
            // A2-28 (#1778): Send pressed from the keyboard goes disabled once the field is empty, which drops its focus
            const sendHadFocus = document.activeElement instanceof HTMLButtonElement && document.activeElement.type === "submit"
              && event.currentTarget.contains(document.activeElement);
            onSubmit();
            // #1176: Send keeps the keyboard up, so the next message can follow (the field had the cursor)
            if (typing || sendHadFocus) fieldBox.current?.querySelector<HTMLElement>("textarea, input")?.focus();
          }}
          onKeyDown={(event) => {
            if (onEmoji && isEmojiShortcut(event)) {
              event.preventDefault();
              if (picker) close("escape"); else open();
            }
          }}>
      {above}
      {picker === "popover" && (
        <ReactionPicker write autoFocus anchor={button} float={button} onClose={close} onPick={pick} />
      )}
      <div className="rounded-xl border border-input bg-background p-1.5 transition-colors focus-within:border-ring">
        {tray}
        {/* LT-2 (#1684): the field keeps room for words (rem, so it grows with the text size); the buttons wrap first */}
        <div className="flex flex-wrap items-end justify-end gap-1">
          {attach}
          {/* LT-11 (#1723): at large text on phones the field takes the first row, and attach, emoji and send share one row under it */}
          <div ref={fieldBox} className="min-w-[min(8rem,100%)] flex-1 max-lg:large-text:order-first max-lg:large-text:basis-full">{children}</div>
          {onEmoji && (
            <button ref={button} type="button" aria-label="Add an emoji" aria-keyshortcuts={EMOJI_SHORTCUT} aria-expanded={!!picker}
                    onClick={() => (picker ? close("outside") : open())} className={cn(HIT_AREA_44, iconButton)}>
              <SmilePlusIcon aria-hidden="true" className="size-[18px]" />
            </button>
          )}
          <button type="submit" disabled={!ready} aria-label="Send" aria-describedby={waiting ? "composer-waiting" : undefined}
                  // pressing Send mustn't take the cursor (and the phone keyboard) away from the field
                  onPointerDown={(event) => { sendPressedWhileTyping.current = !!fieldBox.current?.contains(document.activeElement); event.preventDefault(); }}
                  className={cn(HIT_AREA_44, iconButton, "disabled:cursor-default",
                                ready ? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground" : "bg-muted")}>
            {waiting ? <Loader2Icon aria-hidden="true" className="size-[18px] animate-spin motion-reduce:animate-none" /> : <SendHorizontalIcon aria-hidden="true" className="size-[18px]" />}
          </button>
        </div>
      </div>
      {waiting && <p id="composer-waiting" className="mt-1 text-xs text-muted-foreground">Waiting for uploads</p>}
      {below}
      {onEmoji && (
        <BottomSheet open={picker === "sheet"} onOpenChange={(next) => { if (!next) close("outside"); }} title="Pick an emoji" data-emoji-sheet="">
          {picker === "sheet" && <ReactionPicker write inSheet width="100%" className="border-0 shadow-none" onClose={close} onPick={pick} />}
        </BottomSheet>
      )}
    </form>
  );
}

/** The text field inside ComposerFrame: no border of its own, grows with its text up to a few lines. */
// UXM-178: at most 10rem or 30% of what's visible (the keyboard counts), then it scrolls inside
// P1722-7: at large text on phones the field rests at two lines (the chat keeps its height) and grows once focused
export const COMPOSER_FIELD = "min-h-9 max-h-[min(10rem,calc(var(--vv-height,100dvh)*0.3))] max-lg:large-text:[&:not(:focus)]:max-h-[calc(2lh+1rem)] resize-none border-0 bg-transparent px-1.5 py-2 shadow-none focus-visible:border-0 focus-visible:outline-hidden dark:bg-transparent";
