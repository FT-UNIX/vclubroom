import { useState } from "react";
import { useChatAttachments } from "@/features/media";
import { COMPOSER_FIELD, ComposerFrame, insertAtCaret, messageKeys } from "@/shared/chat";
import { Textarea } from "@/shared/ui/textarea";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";

/** Up to 4 attachments per message (the backend allows 10), like a post. */
const MAX_ATTACHMENTS = 4;

/**
 * Enter sends, Shift+Enter starts a new line. A message needs text or an attachment, and waits for its uploads.
 * E58-S04: the paperclip inside the field at the left, the emoji button and Send at the right.
 */
export function MessageComposer({ onSend, onTyping, placeholder = "Write a message…" }: {
  onSend: (body: string, mediaIds: string[]) => void; onTyping?: () => void; placeholder?: string;
}) {
  const [body, setBody] = useState("");
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // E39-S03
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const files = useChatAttachments({ max: MAX_ATTACHMENTS, onChange: (ids, busy) => { setMediaIds(ids); setUploading(busy); } });
  const ready = (!!body.trim() || mediaIds.length > 0) && !uploading;

  function send() {
    if (!ready) return;
    onSend(body.trim(), mediaIds);
    setBody("");
    files.clear();
  }

  return (
    <ComposerFrame onSubmit={send} ready={ready} waiting={uploading} attach={files.button} tray={files.tray} above={emoji.list}
                   onEmoji={(e, o) => insertAtCaret(emoji.fieldProps.ref.current, body, e, setBody, o)}>
      <Textarea
        {...emoji.fieldProps}
        aria-label="Write a message"
        placeholder={placeholder}
        rows={1}
        className={COMPOSER_FIELD}
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          if (event.target.value.trim()) onTyping?.();
        }}
        onKeyDown={(event) => {
          if (emoji.onKeyDown(event)) return;
          messageKeys(event, { onEnter: send });
        }}
      />
    </ComposerFrame>
  );
}
