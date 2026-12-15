import { useId, useState } from "react";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { MediaPicker } from "@/features/media";
import { Button } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { Textarea } from "@/shared/ui/textarea";
import { useCreatePost } from "./api";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { toastError } from "@/shared/ui/toastError";
import { useHoldsUnsentFiles } from "@/shared/lib/useAppUpdate";
import { useDraftText } from "@/shared/chat/placeDrafts";

/** Write a post: Markdown text and/or attachments; publishing waits until every upload is done. */
export function PostComposer({ channelId }: { channelId: string }) {
  const create = useCreatePost(channelId);
  const [body, setBody] = useDraftText(`post.${channelId}`);          // FUB-1: kept across a reload, per person
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // E39-S03
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  useHoldsUnsentFiles(mediaIds.length > 0);                         // UP-1: the update bar warns
  const [uploading, setUploading] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);       // a new key empties the picker after publishing

  const empty = !body.trim() && mediaIds.length === 0;
  // #1704: what the server refuses (empty, too long) is said under the box, keeping the text
  const fieldId = useId();
  const failures = useFieldFailures({
    words: { body: { required: "Write something or attach a file.", tooLong: "Use 20,000 characters or fewer." } },
    codes: { EMPTY_POST: ["body", "Write something or attach a file."] },
    ids: { body: fieldId },
  });

  function publish() {
    create.mutate({ body, mediaIds, draft: `post.${channelId}` }, {
      onSuccess: () => {
        setBody("");
        setMediaIds([]);
        setPickerKey((k) => k + 1);
      },
      onError: (error) => { if (!failures.show(error)) toastError(error, "post"); },
    });
  }

  return (
    <Card size="sm">
      <CardContent className="space-y-3">
        <Textarea
          {...emoji.fieldProps}
          onKeyDown={(event) => { emoji.onKeyDown(event); }}
          aria-label="Write a post"
          placeholder="Share something with the club… (Markdown works)"
          rows={3}
          value={body}
          onChange={(event) => { setBody(event.target.value); failures.clear("body"); }}
          id={fieldId}
          aria-invalid={!!failures.errors.body || undefined}
          aria-describedby={failures.errors.body ? `${fieldId}-error` : undefined}
        />
        {emoji.list}
        {failures.errors.body && <p id={`${fieldId}-error`} className="text-xs font-medium text-destructive-ink">{failures.errors.body}</p>}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <MediaPicker
            key={pickerKey}
            purpose="POST_ATTACHMENT"
            onChange={(ids, busy) => {
              setMediaIds(ids);
              setUploading(busy);
            }}
          />
          <Button onClick={publish} disabled={empty || uploading || create.isPending}>
            {uploading ? "Uploading…" : "Post"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
