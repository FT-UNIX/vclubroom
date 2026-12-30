import { useId, useState } from "react";
import { toast } from "sonner";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { MediaPicker } from "@/features/media";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { MAX_IMAGES, MAX_LENGTH, type Topic, usePublish } from "./api";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { ChoiceSelect } from "@/shared/ui/select";
import { toastError } from "@/shared/ui/toastError";
import { useHoldsUnsentFiles } from "@/shared/lib/useAppUpdate";
import { draftBoxProps, useDraftText } from "@/shared/chat/placeDrafts";

/** FUB-1: where Community's composer keeps its text: per reply, quote or topic. */
export const communityDraft = ({ replyTo, quoteOf, topicId }: { replyTo?: string; quoteOf?: string; topicId?: string }) =>
  replyTo ? `community.reply.${replyTo}` : quoteOf ? `community.quote.${quoteOf}` : `community.post.${topicId ?? "any"}`;
import { Link } from "@/shared/navigation";

/**
 * Write a community post (in a topic) or a reply (replyTo): up to 500 characters and 4 images. Without a fixed topic,
 * the writer picks one.
 */
export function CommunityComposer({ topics, topicId, replyTo, quoteOf, placeholder = "What's on your mind?", onDone, onCancel }: {
  topics?: Topic[];
  topicId?: string;
  replyTo?: string;
  quoteOf?: string;
  placeholder?: string;
  onDone?: () => void;
  /** A Cancel button (the quote box): gets the text, to discard the draft with Undo */
  onCancel?: (text: string) => void;
}) {
  const publish = usePublish();
  // FUB-1: kept across a reload, per person, for this reply, quote or topic
  const place = communityDraft({ replyTo, quoteOf, topicId });
  const [body, setBody, read] = useDraftText(place);
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(body, setBody);     // E39-S03
  const [chosenTopic, setChosenTopic] = useState("");
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  useHoldsUnsentFiles(mediaIds.length > 0);                         // UP-1: the update bar warns
  const [uploading, setUploading] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);
  const length = [...body].length;
  const topic = topicId ?? chosenTopic;
  const ready = (body.trim() || mediaIds.length > 0) && length <= MAX_LENGTH && (replyTo || topic || quoteOf) && !uploading;
  // #1704: what the server refuses is said under the composer, keeping the text and pictures
  const fieldId = useId();
  const failures = useFieldFailures({
    words: { body: { required: "Write something or add a picture.", tooLong: `Use ${MAX_LENGTH.toLocaleString("en")} characters or fewer.` }, mediaIds: {}, topicId: {} },
    codes: {
      COMMUNITY_POST_EMPTY: ["body", "Write something or add a picture."],
      COMMUNITY_POST_TOO_LONG: ["body", `Use ${MAX_LENGTH.toLocaleString("en")} characters or fewer.`],
      COMMUNITY_TOO_MANY_IMAGES: ["mediaIds", `A post can have up to ${MAX_IMAGES} pictures.`],
      COMMUNITY_TOPIC_INVALID: ["topicId", "Choose a topic."],
    },
    ids: { body: fieldId, topicId: `${fieldId}-topic` },
  });
  // IV6-1 (#1384): Post stays pressable; pressed with something missing, it says what, under the composer
  const [tried, setTried] = useState(false);
  const empty = !body.trim() && mediaIds.length === 0;
  const bodyError = tried && empty ? "Write something or add a picture."
    : tried && length > MAX_LENGTH ? `Use ${MAX_LENGTH.toLocaleString("en")} characters or fewer.` : failures.errors.body;
  const topicError = tried && !(replyTo || topic || quoteOf) ? "Choose a topic." : failures.errors.topicId;
  const problem = bodyError ?? failures.errors.mediaIds ?? topicError;

  function send() {
    if (publish.isPending || uploading) return;
    if (!ready) {
      setTried(true);
      document.getElementById(empty || length > MAX_LENGTH ? fieldId : `${fieldId}-topic`)?.focus();
      return;
    }
    // the hook clears the draft, even if the box or the page is gone by then (#1359 review)
    publish.mutate({ body, mediaIds, ...(replyTo ? { replyTo } : quoteOf ? { quoteOf } : { topicId: topic }), draft: place }, {
      onSuccess: () => {
        setBody("");
        setMediaIds([]);
        setPickerKey((k) => k + 1);
        // CG-1 (#1096): a new post says it went, since with Following on the feed doesn't show my own
        if (!replyTo && !quoteOf) toast("Posted.");
        onDone?.();
      },
      onError: (e) => { if (!failures.show(e)) toastError(e, "post"); },
    });
  }

  return (
    <div className="space-y-2 rounded-xl border p-3">
      <Textarea {...emoji.fieldProps} onKeyDown={(event) => { emoji.onKeyDown(event); }}
                {...draftBoxProps(read)} aria-label={replyTo ? "Write a reply" : "Write a post"} placeholder={placeholder} rows={replyTo ? 2 : 3}
                value={body} onChange={(e) => { setBody(e.target.value); failures.clear("body"); }} id={fieldId}
                aria-invalid={!!bodyError || undefined} aria-describedby={problem ? `${fieldId}-error` : undefined} />
      {emoji.list}
      {/* E57-S07: one row on phones too: the paperclip, the topic taking what's left, the count and Post */}
      {/* VS-16 (#1758): at large text the topic picker takes its own full line */}
      <div className="flex items-start justify-between gap-2 max-lg:large-text:flex-wrap">
        <div className="flex min-w-0 flex-1 items-start gap-2 max-lg:large-text:basis-full max-lg:large-text:flex-wrap">
          <MediaPicker key={pickerKey} purpose="POST_ATTACHMENT" picturesOnly max={MAX_IMAGES} compact
                       onChange={(ids, busy) => { setMediaIds(ids); setUploading(busy); failures.clear("mediaIds"); }} />
          {!replyTo && !topicId && !quoteOf && (
            <ChoiceSelect id={`${fieldId}-topic`} aria-label="Topic" placeholder="Choose a topic…" value={chosenTopic}
                          onValueChange={(next) => { setChosenTopic(next); failures.clear("topicId"); }}
                          aria-invalid={!!topicError || undefined} aria-describedby={topicError ? `${fieldId}-error` : undefined}
                          className="min-w-0 flex-1 sm:max-w-48 sm:flex-none max-lg:large-text:data-[size=default]:h-auto max-lg:large-text:max-w-none max-lg:large-text:basis-full max-lg:large-text:whitespace-normal max-lg:large-text:*:data-[slot=select-value]:line-clamp-none" options={(topics ?? []).map((t) => ({ value: t.id ?? "", label: t.name ?? "" }))} />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 max-lg:large-text:ml-auto">
          <span aria-live="polite" className={cn("text-xs tabular-nums text-muted-foreground", length > MAX_LENGTH && "text-destructive")}>
            {length > MAX_LENGTH - 50 ? `${MAX_LENGTH - length}` : ""}
          </span>
          {onCancel && <Button type="button" variant="ghost" size="sm" onClick={() => onCancel(body)}>Cancel</Button>}
          <Button size="sm" onClick={send} busy={uploading || publish.isPending}>
            {uploading ? "Uploading…" : replyTo ? "Reply" : quoteOf ? "Quote" : "Post"}
          </Button>
        </div>
      </div>
      {problem && <p id={`${fieldId}-error`} className="text-xs font-medium text-destructive-ink">{problem}</p>}
      {/* CO-2 / CF2-1 (#1209): the rules stay in reach after the first-post sheet; not under every reply */}
      {!replyTo && (
        <p className="text-xs text-muted-foreground">
          By posting you agree to the <Link to="/rules" className="text-link underline underline-offset-4">Community rules</Link>
        </p>
      )}
    </div>
  );
}
