import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { useChatAttachments } from "@/features/media";
import { COMPOSER_FIELD, ComposerFrame, insertAtCaret, type Mentionable, MentionOptions, messageKeys, draftBoxProps, useDraftText, useMentionPicker } from "@/shared/chat";
import { Textarea } from "@/shared/ui/textarea";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { useHoldsUnsentFiles } from "@/shared/lib/useAppUpdate";

/** Up to 4 attachments per message (the backend allows 10), like a post. */
const MAX_ATTACHMENTS = 4;

/**
 * The one composer of every chat (E58-S04, S05). Enter sends, Shift+Enter starts a new line. A message needs text or an
 * attachment, and waits for its uploads. The paperclip inside the field at the left, the emoji button and Send at the
 * right. `:name` suggests the place's emoji; in a group DM, `@` suggests its people (E38-S03).
 */
export function MessageComposer({ onSend, onTyping, placeholder = "Write a message…", maxLength = 4000, attachments = true, people = [], above, draftKey, describedBy, autoFocus = false, onEscape, fieldRef }: {
  onSend: (body: string, mediaIds: string[]) => void; onTyping?: () => void; placeholder?: string; maxLength?: number;
  /** The paperclip (U-44: in every chat). */
  attachments?: boolean;
  /** Who can be mentioned. */
  people?: Mentionable[];
  /** Over the field: "Replying to…". */
  above?: ReactNode;
  /** The place, whose draft this is: kept for the tab, back when the place is (WA-2, WA-3). */
  draftKey?: string;
  /** R7F-6: the id of what the field is about, the reply bar's "Replying to …". */
  describedBy?: string;
  /** Focus the field on mount (R7F-21: a new conversation opens on it). */
  autoFocus?: boolean;
  /** KA-2: Escape in the field, once no picker took it (a reply cancels). */
  onEscape?: () => void;
  /** KA-3: lets the page put focus back in the field. */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  // HY-2 (#1380): the draft is read once hydrated (the server can't read it), not in the first render
  const [body, setBody, read] = useDraftText(draftKey);
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // E39-S03
  const mentions = useMentionPicker(people);
  const field = emoji.fieldProps.ref;
  useEffect(() => { if (fieldRef) fieldRef.current = field.current; });
  const apply = ({ text, caret }: { text: string; caret: number }) => {
    setBody(text);
    requestAnimationFrame(() => field.current?.setSelectionRange(caret, caret));
  };
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  useHoldsUnsentFiles(mediaIds.length > 0);                         // UP-1: the update bar warns
  const [uploading, setUploading] = useState(false);
  const files = useChatAttachments({ max: MAX_ATTACHMENTS, onChange: (ids, busy) => { setMediaIds(ids); setUploading(busy); } });
  const ready = (!!body.trim() || mediaIds.length > 0 || files.failed > 0) && !uploading;
  const [unsent, setUnsent] = useState<string | null>(null);
  useEffect(() => { if (files.failed === 0) setUnsent(null); }, [files.failed]);

  function send() {
    if (!ready) return;
    // #963: never send without a file that didn't upload; say so above the composer and go to its Try again
    if (files.failed > 0) {
      setUnsent(files.failed === 1 ? "1 file didn't upload. Try again or remove it." : `${files.failed} files didn't upload. Try again or remove them.`);
      requestAnimationFrame(files.focusFailed);
      return;
    }
    onSend(mentions.toTokens(body.trim()), mediaIds);
    mentions.reset();
    setBody("");
    files.clear();
  }

  const listed = people.length > 0;
  return (
    <ComposerFrame onSubmit={send} ready={ready} waiting={uploading} attach={attachments && files.button} tray={attachments && files.tray}
                   above={<>{above}{unsent && <p role="alert" className="px-1 pb-1 text-xs text-destructive-ink">{unsent}</p>}{emoji.list}{mentions.open && <MentionOptions options={mentions.options} active={mentions.active} onPick={(who) => apply(mentions.pick(body, who))} />}</>}
                   onEmoji={(e, o) => insertAtCaret(field.current, body, e, setBody, o)}>
      <Textarea
        {...emoji.fieldProps}
        aria-label="Write a message"
        data-composer=""
        {...draftBoxProps(read)}
        aria-describedby={describedBy}
        autoFocus={autoFocus}
        placeholder={placeholder}
        rows={1}
        maxLength={maxLength}
        className={COMPOSER_FIELD}
        // a group DM's field is a combobox for its people too; whichever list is open is the one it controls
        {...(listed && (mentions.open || !emoji.list) && {
          role: "combobox", "aria-autocomplete": "list" as const, "aria-expanded": mentions.open,
          "aria-controls": mentions.open ? "mention-options" : undefined,
          "aria-activedescendant": mentions.open ? `mention-${mentions.options[mentions.active]?.id}` : undefined,
        })}
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          mentions.changed(event.target.value, event.target.selectionStart ?? event.target.value.length);
          if (event.target.value.trim()) onTyping?.();
        }}
        onKeyDown={(event) => {
          if (mentions.keyDown(event, body, apply)) return;
          if (emoji.onKeyDown(event)) return;
          messageKeys(event, { onEnter: send, onEscape });
        }}
      />
    </ComposerFrame>
  );
}
