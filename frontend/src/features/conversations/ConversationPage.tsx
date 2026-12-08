import { ArrowLeftIcon, CornerUpLeftIcon, Loader2Icon, MessageSquareOffIcon, PencilIcon, SendHorizontalIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { BlockedContent } from "@/features/profiles";
import { ReportButton } from "@/features/reports";
import { ApiError } from "@/shared/api/errors";
import { formatDateTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Button, buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { useUndoable } from "@/shared/ui/useUndoable";
import { useConversationTyping, type DirectMessage, flatten, useChangeDirectMessage, useConversation, useDirectMessages, useMarkConversationRead, useReactToDirectMessage,
  useSendDirectMessage } from "./api";
import { TypingLine } from "@/shared/realtime/typing";
import { ReactionBar } from "@/shared/ui/ReactionBar";
import { MediaPicker, MediaView } from "@/features/media";
import { type Mentionable, MentionOptions, MessageText, plainText, useMentionPicker, withTokens } from "./mentions";
import { GroupPanel } from "./GroupPanel";
import { conversationName } from "./names";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { cn } from "@/shared/lib/utils";
import { STICKY_COMPOSER } from "@/shared/ui/stickyComposer";

/**
 * /messages/:id (E27-S02): one conversation. Older messages load on demand; a "New" divider marks where I had stopped
 * reading when I opened it; what's shown counts as read. Read-only when we can no longer message each other.
 */
export function ConversationPage() {
  const { id = "" } = useParams();
  const { data: conversation, error, isPending } = useConversation(id);
  const messages = useDirectMessages(id);
  const { data: me } = useMe();
  const send = useSendDirectMessage(id);
  const typing = useConversationTyping(id, me?.id);
  const change = useChangeDirectMessage(id);
  const undo = useUndoable();                                   // E57-S03: deleting your message offers Undo
  const [replyingTo, setReplyingTo] = useState<DirectMessage | null>(null);   // E38-S01
  const { mutate: markRead } = useMarkConversationRead(id);
  const [stoppedAt, setStoppedAt] = useState<{ id: string; at: number | null } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  usePageTitle(conversationName(conversation), "Messages");

  const list = flatten(messages.data);
  const lastId = list.at(-1)?.id;

  // Where I had stopped, captured once per conversation before anything marks it read.
  useEffect(() => {
    if (conversation && stoppedAt?.id !== id) setStoppedAt({ id, at: conversation.lastReadMessageId ?? null });
  }, [conversation, id, stoppedAt?.id]);

  // What's on screen is read: the newest message shown, now and whenever a new one arrives.
  useEffect(() => {
    if (typeof lastId === "number") markRead(lastId);
  }, [lastId, markRead]);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end" });
  }, [lastId]);

  if (isPending) return <Skeleton className="h-64 max-w-2xl" />;
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState icon={MessageSquareOffIcon} title="Conversation not found" description="It doesn't exist, or you're not in it." />;
  }
  if (!conversation) return <EmptyState icon={MessageSquareOffIcon} title="Couldn't load this conversation" description="Please try again." />;

  const stopped = stoppedAt?.id === id ? stoppedAt.at : undefined;
  const firstNewId = stopped === undefined ? undefined
    : list.find((m) => (m.id ?? 0) > (stopped ?? 0) && m.author?.id !== me?.id && !m.deleted && !m.system)?.id;

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <header className="flex items-center gap-2">
        <Link to="/messages" aria-label="All messages" className={buttonVariants({ variant: "ghost", size: "icon" })}><ArrowLeftIcon /></Link>
        {conversation.picture?.url && <img src={conversation.picture.url} alt="" className="size-9 shrink-0 rounded-lg object-cover" />}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">
            {conversation.title ?? (conversation.people ?? []).map((p, i) => (
              <span key={p.id}>{i > 0 && ", "}<PersonLink login={p.login} name={p.displayName} /><AccountLabel label={p.label} /></span>
            ))}
          </h1>
          {conversation.description && <p className="truncate text-sm text-muted-foreground" title={conversation.description}>{conversation.description}</p>}
        </div>
        {conversation.kind === "GROUP" && <GroupPanel conversation={conversation} meId={me?.id} />}
      </header>
      {messages.hasNextPage && (
        <Button variant="outline" size="sm" className="self-center" disabled={messages.isFetchingNextPage}
                onClick={() => void messages.fetchNextPage()}>Show older messages</Button>
      )}
      {list.length === 0 ? (
        <p className="text-sm text-muted-foreground">No messages yet. Say hello.</p>
      ) : (
        <ol aria-label="Messages" className="space-y-3">
          {list.filter((message) => !undo.isHidden(String(message.id))).map((message) => (
            <li key={message.id}>
              {message.id === firstNewId && (
                <div role="separator" aria-label="New messages" className="my-2 flex items-center gap-2 text-xs font-medium text-destructive">
                  <span className="h-px flex-1 bg-destructive/40" /> New <span className="h-px flex-1 bg-destructive/40" />
                </div>
              )}
              <MessageRow message={message} conversationId={id} mine={!!me?.id && message.author?.id === me.id}
                          canEdit={!!conversation.canWrite} onReply={conversation.canWrite ? () => setReplyingTo(message) : undefined}
                          quoteLoaded={list.some((m) => m.id === message.replyTo?.id)} myId={me?.id}
                          onDelete={() => undo.run(String(message.id), {
                            message: "Message deleted.", keepHidden: true, commit: () => change.mutateAsync({ messageId: message.id ?? 0 }),
                          })} />
            </li>
          ))}
        </ol>
      )}
      <div ref={bottom} />
      {conversation.canWrite ? (
        <div className={cn(STICKY_COMPOSER, "space-y-2 py-2")}>
          <TypingLine names={typing.names} />
          {replyingTo && (
            <div className="flex items-center gap-2 rounded-md border-l-2 border-primary bg-muted/40 px-3 py-1.5 text-xs">
              <CornerUpLeftIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                Replying to <span className="font-medium">{replyingTo.author?.displayName ?? "someone"}</span>: {plainText(replyingTo.body, replyingTo.mentions)}
              </span>
              <Button variant="ghost" size="icon" className="size-11 sm:size-6" aria-label="Cancel reply" onClick={() => setReplyingTo(null)}>
                <XIcon />
              </Button>
            </div>
          )}
          <Composer disabled={send.isPending} onTyping={typing.typed}
                    people={conversation.kind === "GROUP" ? (conversation.people ?? []).filter((p) => p.id !== me?.id) : []}
                    onSend={(body, mediaIds) => {
                      typing.stop();
                      send.mutate({ body, replyToId: replyingTo?.id, mediaIds }, { onError: (e) => toast.error(e.message) });
                      setReplyingTo(null);
                    }} />
        </div>
      ) : (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
          You can't send messages here anymore. You can still read the conversation and remove your own messages.
        </p>
      )}
    </div>
  );
}

/** E38-S01: what a reply answers; a click jumps to it (when it's loaded) and flashes it. */
function ReplyQuote({ reply, loaded }: { reply: NonNullable<DirectMessage["replyTo"]>; loaded: boolean }) {
  const text = (
    <>
      <CornerUpLeftIcon aria-hidden="true" className="mr-1 inline size-3" />
      <span className="font-medium">{reply.author?.displayName ?? "Someone"}</span><AccountLabel label={reply.author?.label} className="ml-1 leading-4" />
      {": "}{reply.deleted ? <span className="italic">Message removed</span> : reply.body}
    </>
  );
  const look = "block w-full truncate rounded-md border-l-2 border-muted-foreground/40 bg-muted/40 px-2 py-1 text-left text-xs text-muted-foreground";
  if (!loaded) {                                            // not on screen: plain text, not a dead button (design review)
    return <p className={look} title="Older message, scroll up to find it">{text}</p>;
  }
  const jump = () => {
    const target = document.getElementById(`dm-${reply.id}`);
    if (!target) return;
    target.scrollIntoView?.({ block: "center", behavior: "smooth" });
    target.classList.add("bg-primary/10");
    setTimeout(() => target.classList.remove("bg-primary/10"), 1500);
  };
  return (
    <button type="button" onClick={jump} className={`${look} hover:bg-muted`}>{text}</button>
  );
}

function MessageRow({ message, conversationId, mine, canEdit, onReply, quoteLoaded, myId, onDelete }: {
  message: DirectMessage; conversationId: string; mine: boolean; canEdit: boolean; onReply?: () => void; quoteLoaded: boolean;
  myId?: string;
  /** Your own message: it goes at once, with Undo. */
  onDelete: () => void;
}) {
  const change = useChangeDirectMessage(conversationId);
  const react = useReactToDirectMessage(conversationId);
  const [draft, setDraft] = useState<string | null>(null);
  const name = message.author?.displayName ?? message.author?.login ?? "Someone";
  if (message.system) {                                     // E27-S03: who joined, left, was removed, or renamed it
    return <p className="text-center text-xs text-muted-foreground italic">{message.body}</p>;
  }
  return (
    <BlockedContent authorId={message.author?.id} kind="message">
      <div id={`dm-${message.id}`} className="group space-y-1 rounded-md transition-colors">
        <p className="text-xs text-muted-foreground">
          <PersonLink login={message.author?.login} name={name} className="font-medium text-foreground" />
          {message.createdAt && ` · ${formatDateTime(message.createdAt)}`}
          {message.editedAt && !message.deleted && " · edited"}
        </p>
        {message.replyTo && <ReplyQuote reply={message.replyTo} loaded={quoteLoaded} />}
        {message.deleted ? (
          <p className="text-sm text-muted-foreground italic">Message removed</p>
        ) : draft !== null ? (
          <form className="flex gap-2" onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            change.mutate({ messageId: message.id ?? 0, body: withTokens(draft.trim(), message.mentions ?? []) }, { onSuccess: () => setDraft(null), onError: (err) => toast.error(err.message) });
          }}>
            <Textarea aria-label="Edit your message" value={draft} rows={2} onChange={(e) => setDraft(e.target.value)} />
            <div className="flex flex-col gap-1">
              <Button type="submit" size="sm" disabled={change.isPending}>Save</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              {message.body && (
                <p className="text-sm whitespace-pre-wrap break-words">
                  <MessageText body={message.body} mentions={message.mentions} myId={myId} />
                </p>
              )}
              {!!message.media?.length && (                 // E38-S02: links only the conversation's people get
                <div className="grid max-w-md gap-2">
                  {message.media.map((media, i) => <MediaView key={media.id ?? i} media={media} />)}
                </div>
              )}
            </div>
            {onReply && (
              <span className="shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <Button variant="ghost" size="icon" className="size-7" aria-label="Reply" onClick={onReply}><CornerUpLeftIcon /></Button>
              </span>
            )}
            {!mine && (
              <span className="shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                <ReportButton targetType="DIRECT_MESSAGE" targetId={String(message.id)} variant="icon" />
              </span>
            )}
            {mine && (
              <span className="flex shrink-0 gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                {canEdit && (
                  <Button variant="ghost" size="icon" className="size-7" aria-label="Edit message" onClick={() => setDraft(plainText(message.body, message.mentions))}>
                    <PencilIcon />
                  </Button>
                )}
                <Button variant="ghost" size="icon" className="size-7" aria-label="Delete message" onClick={onDelete}>
                  <Trash2Icon />
                </Button>
              </span>
            )}
          </div>
        )}
        {!message.deleted && (
          <ReactionBar counts={message.reactionCounts} mine={message.myReactions}
                       onToggle={(emoji, add) => react.mutate({ messageId: message.id ?? 0, emoji, add }, { onError: (e) => toast.error(e.message) })} />
        )}
      </div>
    </BlockedContent>
  );
}

/** Up to 4 attachments per message, as in club chat (the backend allows 10). */
const MAX_ATTACHMENTS = 4;

/**
 * Enter sends, Shift+Enter starts a new line (not while an input method is composing). E38-S02: attachments with the
 * club chat's upload; a message needs text or an attachment, and waits for its uploads.
 */
function Composer({ onSend, onTyping, disabled, people = [] }: {
  onSend: (body: string, mediaIds: string[]) => void; onTyping?: () => void; disabled: boolean; people?: Mentionable[];
}) {
  const [body, setBody] = useState("");
  const mentions = useMentionPicker(people);              // E38-S03: groups only
  const field = useRef<HTMLTextAreaElement>(null);
  const apply = ({ text, caret }: { text: string; caret: number }) => {
    setBody(text);
    requestAnimationFrame(() => field.current?.setSelectionRange(caret, caret));
  };
  const [mediaIds, setMediaIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pickerKey, setPickerKey] = useState(0);       // a new key empties the picker after sending
  const ready = (!!body.trim() || mediaIds.length > 0) && !uploading && !disabled;
  const send = () => {
    if (!ready) return;
    onSend(mentions.toTokens(body.trim()), mediaIds);
    mentions.reset();
    setBody("");
    setMediaIds([]);
    setPickerKey((key) => key + 1);
  };
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="flex items-end gap-2">
        <Textarea ref={field} aria-label="Write a message" placeholder="Write a message…" rows={1} maxLength={4000} className="min-h-10 resize-none"
                  role={people.length ? "combobox" : undefined} aria-autocomplete={people.length ? "list" : undefined}
                  aria-expanded={people.length ? mentions.open : undefined} aria-controls={mentions.open ? "mention-options" : undefined}
                  aria-activedescendant={mentions.open ? `mention-${mentions.options[mentions.active]?.id}` : undefined}
                  value={body} onChange={(e) => {
                    setBody(e.target.value);
                    mentions.changed(e.target.value, e.target.selectionStart ?? e.target.value.length);
                    if (e.target.value.trim()) onTyping?.();
                  }}
                  onKeyDown={(e) => {
                    if (mentions.keyDown(e, body, apply)) return;
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      send();
                    }
                  }} />
        <Button type="submit" size="icon" aria-label="Send" aria-describedby={uploading ? "dm-upload-hint" : undefined} disabled={!ready}>
          {uploading ? <Loader2Icon className="animate-spin motion-reduce:animate-none" /> : <SendHorizontalIcon />}
        </Button>
      </div>
      {mentions.open && <MentionOptions options={mentions.options} active={mentions.active} onPick={(who) => apply(mentions.pick(body, who))} />}
      {uploading && <p id="dm-upload-hint" className="text-xs text-muted-foreground">Waiting for uploads</p>}
      <MediaPicker key={pickerKey} purpose="CHAT_ATTACHMENT" max={MAX_ATTACHMENTS}
                   onChange={(ids, busy) => { setMediaIds(ids); setUploading(busy); }} />
    </form>
  );
}
