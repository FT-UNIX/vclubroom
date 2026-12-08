import { ShieldXIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { useBlocks } from "@/features/profiles";
import { ReportDialog } from "@/features/reports";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { Textarea } from "@/shared/ui/textarea";
import { Skeleton } from "@/shared/ui/skeleton";
import { EmojiText } from "@/shared/ui/customEmoji";
import { useUndoable } from "@/shared/ui/useUndoable";
import {
  MAX_MESSAGE_LENGTH, type RoomMessage, type Topic, useCommunityModeration, useDeleteRoomMessage, useRemoveRoomMessage, useRoomHistory,
  useSendRoomMessage,
} from "./api";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { ChatMessages, ChatView, COMPOSER_FIELD, ComposerFrame, insertAtCaret, messageKeys, MessageRow, NewMessagesPill, OlderMessages, type PendingSend, placeMessages, useChatScroll, usePendingSends } from "@/shared/chat";

/**
 * A topic's live room (E32-S02): its history, then new messages as they arrive, and a line to write in. Messages by
 * people I blocked are hidden here; the server leaves them out of the history both ways. E58-S01: in the shared
 * ChatView, full height, grouped by person with day separators.
 */
export function CommunityRoom({ topic }: { topic: Topic }) {
  const slug = topic.slug ?? "";
  const { data: me } = useMe();
  const { data: blocks } = useBlocks();
  const blocked = useMemo(() => new Set((blocks ?? []).map((b) => b.person?.id)), [blocks]);
  const { data, isPending, fetchNextPage, hasNextPage, isFetchingNextPage } = useRoomHistory(slug);
  const [live, setLive] = useState<RoomMessage[]>([]);
  const send = useSendRoomMessage(slug);
  const remove = useDeleteRoomMessage();
  const undo = useUndoable();                                   // E57-S03: your own message goes at once, with Undo
  const moderate = useRemoveRoomMessage();
  const { data: moderation } = useCommunityModeration();
  const [text, setText] = useState("");
  const [reporting, setReporting] = useState<number | null>(null);
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(text, setText);        // E39-S03

  useEffect(() => { setLive([]); }, [slug]);               // a new room starts from its own history

  useTopic<RoomMessage>(topic.id ? `/topic/community/${topic.id}/messages` : null, (envelope) => {
    const message = envelope.payload;
    setLive((current) => envelope.type === "message.deleted"
      ? [...current.filter((m) => m.id !== message.id), message]
      : current.some((m) => m.id === message.id) ? current : [...current, message]);
  });

  // History pages come newest page first; each page is oldest first. Live messages replace their history copies.
  const messages = useMemo(() => {
    const byId = new Map<number, RoomMessage>();
    [...(data?.pages ?? [])].reverse().forEach((page) => page?.items?.forEach((m) => byId.set(m.id ?? 0, m)));
    live.forEach((m) => byId.set(m.id ?? 0, { ...byId.get(m.id ?? 0), ...m }));
    return [...byId.values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)).filter((m) => !blocked.has(m.author?.id));
  }, [data, live, blocked]);

  // E58-S02: my message shows at once, until the server's copy with the same nonce arrives (answer or push)
  const nonces = new Set(messages.map((m) => m.clientNonce).filter(Boolean));
  const outbox = usePendingSends<string>(async (body, clientNonce) => {
    const message = await send.mutateAsync({ body, clientNonce });      // errors: the row says "Not sent", with Retry
    setLive((current) => current.some((m) => m.id === message.id) ? current : [...current, message]);
  }, (nonce) => nonces.has(nonce));

  function submit() {
    const body = text.trim();
    if (!body) return;
    scroll.stickToBottom();
    outbox.send(body);
    setText("");
  }

  type Row = { kind: "message"; message: RoomMessage } | { kind: "pending"; item: PendingSend<string> };
  const rows: Row[] = [
    ...messages.filter((m) => !undo.isHidden(String(m.id))).map((message) => ({ kind: "message" as const, message })),
    ...outbox.waiting.map((item) => ({ kind: "pending" as const, item })),
  ];
  const keyOf = (row: Row) => (row.kind === "message" ? row.message.id ?? 0 : row.item.nonce);
  const scroll = useChatScroll({
    oldestKey: rows[0] && keyOf(rows[0]), newestKey: rows.at(-1) && keyOf(rows.at(-1)!), count: rows.length,
    hasOlder: !!hasNextPage, loadingOlder: isFetchingNextPage, loadOlder: fetchNextPage, resetKey: slug, pendingKey: outbox.settlingKey,
  });
  const placed = placeMessages(rows, (row) => row.kind === "message"
    ? { id: row.message.id ?? 0, authorId: row.message.author?.id, createdAt: row.message.createdAt }
    : { id: row.item.nonce, authorId: me?.id, createdAt: row.item.createdAt });

  const renderMessage = (m: RoomMessage, first: boolean) => {
    const mine = !!me?.id && m.author?.id === me.id;
    return (
      <MessageRow author={m.author} createdAt={m.createdAt} first={first} mine={mine}
                  actions={m.deleted ? undefined : {
                    label: `Message from ${mine ? "you" : m.author?.displayName ?? "someone"}`, author: mine ? "You" : m.author?.displayName,
                    copyText: m.body || undefined,
                    onDelete: mine ? () => undo.run(String(m.id), {
                      message: "Message deleted.", keepHidden: true, commit: () => remove.mutateAsync(m.id ?? 0),
                    }) : undefined,
                    onReport: mine ? undefined : () => setReporting(m.id ?? null),
                    more: !mine && moderation?.moderator ? [{
                      label: "Remove as moderator", icon: ShieldXIcon, destructive: true,
                      onSelect: () => moderate.mutate(m.id ?? 0, { onError: (e) => toast.error(e.message) }),
                    }] : undefined,
                  }}>
        <div className="break-words">
          {m.deleted ? (
            <span className="text-muted-foreground italic">{m.hidden ? "Removed by a moderator." : "This message was deleted."}</span>
          ) : (
            <span className="whitespace-pre-wrap"><EmojiText>{m.body ?? ""}</EmojiText></span>
          )}
        </div>
      </MessageRow>
    );
  };

  return (
    <ChatView label={`${topic.name} room`} scrollRef={scroll.scrollRef}
              scrollProps={{ role: "log", "aria-live": "polite", "aria-label": `${topic.name} room`, onScroll: scroll.onScroll }}
              overlay={<>
                <NewMessagesPill count={scroll.unseen} onClick={scroll.jumpToBottom} />
                {reporting !== null && <ReportDialog targetType="ROOM_MESSAGE" targetId={String(reporting)} open onOpenChange={(open) => { if (!open) setReporting(null); }} />}
              </>}
              footer={(
                <>
                  {/* E58-S04: the chat composer; files come to rooms with S05 */}
                  <ComposerFrame onSubmit={submit} ready={!!text.trim()} above={emoji.list}
                                 onEmoji={(e, o) => insertAtCaret(emoji.fieldProps.ref.current, text, e, setText, o)}>
                    <Textarea {...emoji.fieldProps} rows={1} className={COMPOSER_FIELD} aria-label={`Message ${topic.name}`} placeholder={`Message ${topic.name}…`}
                              value={text} maxLength={MAX_MESSAGE_LENGTH} onChange={(e) => setText(e.target.value)}
                              onKeyDown={(event) => { if (!emoji.onKeyDown(event)) messageKeys(event, { onEnter: submit }); }} />
                  </ComposerFrame>
                </>
              )}>
      <OlderMessages topRef={scroll.topRef} hasOlder={!!hasNextPage} loading={isFetchingNextPage} onLoad={() => void fetchNextPage()} />
      {isPending ? <Skeleton className="h-24" /> : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No messages yet. Say hi to everyone in {topic.name}!</p>
      ) : (
        <ChatMessages placed={placed} keyOf={keyOf}>
          {({ item: row, first }) => row.kind === "pending" ? (
            <MessageRow author={me ?? undefined} createdAt={row.item.createdAt} first={first} mine
                        status={row.item.error === undefined ? { sending: true }
                          : { error: row.item.error, onRetry: () => outbox.retry(row.item.nonce), onDiscard: () => outbox.discard(row.item.nonce) }}>
              <span className="break-words whitespace-pre-wrap"><EmojiText>{row.item.payload}</EmojiText></span>
            </MessageRow>
          ) : renderMessage(row.message, first)}
        </ChatMessages>
      )}
    </ChatView>
  );
}
