import { HistoryIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { MediaView } from "@/features/media";
import { BlockedContent } from "@/features/profiles";
import { ReportButton } from "@/features/reports";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { LinkedText } from "@/shared/ui/LinkedText";
import { Skeleton } from "@/shared/ui/skeleton";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { Textarea } from "@/shared/ui/textarea";
import { useUndoable } from "@/shared/ui/useUndoable";
import {
  type ChatMessage, useChatLive, useChatMessages, useDeleteMessage, useEditMessage, useMarkChatRead, useSendMessage,
} from "./api";
import { MessageComposer } from "./MessageComposer";
import { sendChatTyping } from "./typing";
import { TypingLine, useTypingSignal, useTypists } from "@/shared/realtime/typing";
import { SystemRow } from "@/shared/ui/SystemRow";
import { newNonce } from "./nonce";
import { ChatMessages, ChatView, EditedMark, MessageRow, placeMessages } from "@/shared/chat";

/** What the chat needs from the channel the space module found (ChannelView). */
export interface ChatChannel {
  id?: string;
  canWrite?: boolean;
  canModerate?: boolean;
  currentEra?: number;
}

type Pending = { clientNonce: string; body: string; mediaIds: string[]; failed: boolean };

const describeMedia = (count: number) => (count === 1 ? "1 attachment" : `${count} attachments`);

/**
 * A chat channel (08-frontend §9.3): history that grows upwards, live messages, and my own messages shown at once as
 * "sending", then replaced by the server's copy, matched by nonce, whichever arrives first, the answer or the push.
 * ?era=n shows an earlier era, read-only (BR-15). E58-S01: in the shared ChatView, full height, grouped by person.
 */
export function ChatRoom({ channel, readFrom }: {
  channel: ChatChannel;
  /** E24-S02: the last message I had read before opening; null: never opened; undefined: not known yet. */
  readFrom?: number | null;
}) {
  const channelId = channel.id ?? "";
  const [params] = useSearchParams();
  const era = params.get("era") ? Number(params.get("era")) : null;
  const viewingHistory = era !== null && era !== channel.currentEra;
  const { data, isPending, hasNextPage, fetchNextPage, isFetchingNextPage } = useChatMessages(channelId, era);
  const send = useSendMessage(channelId);
  const { data: me } = useMe();
  const [pending, setPending] = useState<Pending[]>([]);
  // Screen readers hear other people's new messages (aria-live); my own are already on screen as I send them.
  const mine = useRef(new Set<string>());
  const [announcement, setAnnouncement] = useState("");
  // E24-S02: where I stopped reading, as it was when I came in: the "New" divider stays there until I leave.
  // Kept with its channel: moving to another chat channel keeps this component mounted (ChannelPage).
  const [stopped, setStopped] = useState<{ channelId?: string; at: number | null } | undefined>(undefined);
  const stoppedAt = stopped && stopped.channelId === channelId ? stopped.at : undefined;
  const { mutate: markRead } = useMarkChatRead();
  const remove = useDeleteMessage(channelId);
  const undo = useUndoable();                                   // E57-S03: deleting your own message offers Undo
  useEffect(() => {
    if (stoppedAt !== undefined || readFrom === undefined) return;
    setStopped({ channelId, at: readFrom });
  }, [readFrom, stoppedAt, channelId]);
  // The last message on screen, for marking read when leaving (#376): one arriving just then isn't counted as read.
  // Kept with its channel: switching chat channels keeps this component mounted.
  const lastShown = useRef<{ channelId: string; id: number } | undefined>(undefined);
  useEffect(() => {
    if (stoppedAt === undefined || viewingHistory || !channelId) return;
    const shown = () => (lastShown.current?.channelId === channelId ? lastShown.current.id : undefined);
    markRead({ channelId, lastSeenMessageId: shown() });   // opening reads it, and so does leaving
    return () => markRead({ channelId, lastSeenMessageId: shown() });
  }, [stoppedAt === undefined, viewingHistory, channelId, markRead]);   // eslint-disable-line react-hooks/exhaustive-deps
  const typists = useTypists(me?.id);
  const typingSignal = useTypingSignal(useCallback(() => sendChatTyping(channelId), [channelId]));
  useChatLive(viewingHistory ? "" : channelId, (message) => {
    typists.stopped(message.author?.id);                     // their message ends their typing line
    if (!mine.current.has(message.clientNonce ?? "")) {
      setAnnouncement(`${message.author?.displayName ?? "Someone"}: ${message.body || describeMedia(message.media?.length ?? 0)}`);
    }
  }, typists.typing);

  const messages = [...(data?.pages ?? [])].reverse().flatMap((page) => page.items ?? []);
  const newest = messages.at(-1)?.id;
  if (newest !== undefined && !viewingHistory) lastShown.current = { channelId, id: newest };
  const known = new Set(messages.map((m) => m.clientNonce));
  // The first message by someone else after where I stopped (only when I had a position: a first visit has no divider).
  const firstUnreadId = typeof stoppedAt === "number" && !viewingHistory
    ? messages.find((m) => (m.id ?? 0) > stoppedAt && !(me?.id && m.author?.id === me.id))?.id
    : undefined;
  const waiting = pending.filter((p) => !known.has(p.clientNonce));

  function deliver(item: Pending) {
    mine.current.add(item.clientNonce);
    setPending((list) => [...list.filter((p) => p.clientNonce !== item.clientNonce), { ...item, failed: false }]);
    send.mutate({ body: item.body, mediaIds: item.mediaIds, clientNonce: item.clientNonce }, {
      onError: (error) => {
        setPending((list) => list.map((p) => p.clientNonce === item.clientNonce ? { ...p, failed: true } : p));
        toast.error(error.message);
      },
    });
  }

  // Stay at the bottom when something new arrives, if the reader was already there; keep the reading position
  // when older messages are added on top.
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previousHeight = useRef(0);
  const pageCount = data?.pages.length ?? 0;
  const lastPageCount = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (pageCount > lastPageCount.current && lastPageCount.current > 0) {
      el.scrollTop += el.scrollHeight - previousHeight.current;          // older page added above
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
    lastPageCount.current = pageCount;
    previousHeight.current = el.scrollHeight;
  }, [messages.length, waiting.length, pageCount]);

  // Scrolling to the top loads the older page (the button does the same where IntersectionObserver is missing).
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasNextPage || !top.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) {
        previousHeight.current = scroller.current?.scrollHeight ?? 0;
        void fetchNextPage();
      }
    });
    observer.observe(top.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  type Row = { kind: "message"; message: ChatMessage } | { kind: "pending"; item: Pending };
  const rows: Row[] = [
    ...messages.filter((m) => !undo.isHidden(String(m.id))).map((message) => ({ kind: "message" as const, message })),
    ...waiting.map((item) => ({ kind: "pending" as const, item })),
  ];
  const placed = placeMessages(rows, (row) => row.kind === "message"
    ? { id: row.message.id ?? 0, authorId: row.message.author?.id, createdAt: row.message.createdAt, system: !!row.message.systemKind && !row.message.deleted }
    : { id: row.item.clientNonce, authorId: me?.id, createdAt: new Date().toISOString() }, { firstNewId: firstUnreadId });

  return (
    <ChatView label="Chat" scrollRef={scroller}
              scrollProps={{ onScroll: (event) => {
                const el = event.currentTarget;
                atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              } }}
              header={viewingHistory && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="flex items-center gap-2"><HistoryIcon className="size-4" aria-hidden="true" /> Era {era}: read-only history.</span>
                  <Link to="?" className={buttonVariants({ variant: "outline", size: "sm" })}>Back to era {channel.currentEra}</Link>
                </div>
              )}
              footer={channel.canWrite && !viewingHistory && (
                <>
                  <TypingLine names={typists.names} />
                  <MessageComposer onTyping={typingSignal.typed} onSend={(body, mediaIds) => {
                    typingSignal.stop();
                    atBottom.current = true;
                    deliver({ clientNonce: newNonce(), body, mediaIds, failed: false });
                  }} />
                </>
              )}>
      <p aria-live="polite" className="sr-only">{announcement}</p>
      <div ref={top} />
      {hasNextPage && (
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" disabled={isFetchingNextPage} onClick={() => {
            previousHeight.current = scroller.current?.scrollHeight ?? 0;
            void fetchNextPage();
          }}>
            {isFetchingNextPage ? "Loading…" : "Load older messages"}
          </Button>
        </div>
      )}
      {isPending ? (
        <Skeleton className="h-16" aria-hidden="true" />
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No messages yet. Say hi.</p>
      ) : (
        <ChatMessages placed={placed} keyOf={(row) => (row.kind === "message" ? row.message.id ?? 0 : row.item.clientNonce)}>
          {({ item: row, first }) => {
            if (row.kind === "pending") {
              const { item } = row;
              return (
                <MessageRow author={me ?? undefined} first={first} mine className={cn(!item.failed && "opacity-60")}>
                  {item.body && <p className="break-words whitespace-pre-wrap"><LinkedText>{item.body}</LinkedText></p>}
                  {item.mediaIds.length > 0 && <p className="text-xs text-muted-foreground">{describeMedia(item.mediaIds.length)}</p>}
                  {item.failed
                    ? <p className="text-xs text-destructive">Not sent. <Button variant="link" size="sm" className="h-auto p-0" onClick={() => deliver(item)}>Retry</Button></p>
                    : <p className="text-xs text-muted-foreground">Sending…</p>}
                </MessageRow>
              );
            }
            const { message } = row;
            if (message.systemKind && !message.deleted) {
              return <li><SystemRow kind={message.systemKind} person={message.author} body={message.body} at={message.createdAt} /></li>;
            }
            // Authors edit and delete their own, moderators delete anyone's; never in an earlier era (BR-15).
            const current = !message.deleted && message.era === channel.currentEra;
            const mine = !!me?.id && message.author?.id === me.id && !!channel.canWrite;
            return (
              <MessageItem message={message} channelId={channelId} first={first} mine={!!me?.id && message.author?.id === me.id}
                           canEdit={current && mine} canDelete={current && (mine || !!channel.canModerate)}
                           onDeleteOwn={() => undo.run(String(message.id), { message: "Message deleted.", keepHidden: true, commit: () => remove.mutateAsync(message.id ?? 0) })}
                           canReport={!message.deleted && !!me?.id && message.author?.id !== me.id} />
            );
          }}
        </ChatMessages>
      )}
    </ChatView>
  );
}

function MessageItem({ message, channelId, first, mine, canEdit, canDelete, canReport, onDeleteOwn }: {
  message: ChatMessage; channelId: string; first: boolean; mine: boolean; canEdit: boolean; canDelete: boolean; canReport: boolean;
  /** Your own message: it goes at once, with Undo. A moderator deleting someone else's is asked first. */
  onDeleteOwn: () => void;
}) {
  const author = message.author?.displayName ?? "Unknown user";
  const edit = useEditMessage(channelId);
  const remove = useDeleteMessage(channelId);
  const [draft, setDraft] = useState<string | null>(null);              // null: not editing
  const [deleting, setDeleting] = useState(false);
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(draft ?? "", setDraft);     // #488: as in the composer

  function save() {
    edit.mutate({ messageId: message.id ?? 0, body: (draft ?? "").trim() }, {
      onSuccess: () => setDraft(null),
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <BlockedContent authorId={message.author?.id} kind="message" listItem>
    <MessageRow author={message.author} createdAt={message.createdAt} first={first} mine={mine}>
      <div className="group">
        {message.deleted ? (
          <p className="text-muted-foreground italic">Message deleted.</p>
        ) : draft !== null ? (
          <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); save(); }}>
            <div className="space-y-1">
              <Textarea {...emoji.fieldProps} onKeyDown={(event) => { emoji.onKeyDown(event); }}
                        aria-label="Edit your message" rows={2} autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} />
              {emoji.list}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
              <Button type="submit" size="sm" disabled={!draft.trim() || edit.isPending}>Save</Button>
            </div>
          </form>
        ) : (
          <>
            {message.body && (
              <p className="break-words whitespace-pre-wrap">
                <LinkedText>{message.body}</LinkedText>{message.editedAt && <EditedMark at={message.editedAt} />}
              </p>
            )}
            {!!message.media?.length && (
              <div className="mt-1 grid max-w-md gap-2">
                {message.media.map((media, i) => <MediaView key={media.id ?? i} media={media} />)}
              </div>
            )}
          </>
        )}
        {draft === null && (canEdit || canDelete || canReport) && (
          <p className="flex gap-2">
            {canEdit && <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={() => setDraft(message.body ?? "")}>Edit</Button>}
            {canDelete && <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={() => (canEdit ? onDeleteOwn() : setDeleting(true))}>Delete</Button>}
            {canReport && <ReportButton targetType="MESSAGE" targetId={String(message.id)} />}
          </p>
        )}
      </div>
      <ConfirmDialog open={deleting} onClose={() => setDeleting(false)} title={`Delete ${author}'s message?`} confirmLabel="Delete message"
                     busyLabel="Deleting…" description="It is replaced by “Message deleted.” for everyone." onConfirm={() => remove.mutateAsync(message.id ?? 0)} />
    </MessageRow>
    </BlockedContent>
  );
}
