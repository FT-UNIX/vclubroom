import { useEffect, useMemo, useRef, useState } from "react";
import { useMe } from "@/features/auth";
import { ChatThread } from "@/features/chat";
import { useBlocks } from "@/features/profiles";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { failedLoad } from "@/shared/ui/failedLoad";
import {
  MAX_MESSAGE_LENGTH, type RoomMessage, type Topic, useCommunityModeration, useDeleteRoomMessage, useEditRoomMessage, useReactToRoomMessage,
  useRemoveRoomMessage, useRoomHistory, useSendRoomMessage,
} from "./api";
import { isolate } from "@/shared/lib/bidi";
import { jumpTo } from "@/shared/lib/jumpTo";
import { toast } from "sonner";

/**
 * A topic's live room (E32-S02): its history, then new messages as they arrive. Messages by people I blocked are hidden
 * here; the server leaves them out of the history both ways. E58-S05: the shared chat thread, with replies, reactions,
 * edits and attachments as in the other chats.
 */
export function CommunityRoom({ topic, target, onArrived }: {
  topic: Topic;
  target?: number;
  /** #1080: the linked message was reached, or isn't there: the link has done its work. */
  onArrived?: () => void;
}) {
  const slug = topic.slug ?? "";
  const { data: me } = useMe();
  const { data: blocks } = useBlocks();
  const blocked = useMemo(() => new Set((blocks ?? []).map((b) => b.person?.id)), [blocks]);
  const history = useRoomHistory(slug);
  const { data, isPending, fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = history;
  const [live, setLive] = useState<RoomMessage[]>([]);
  const send = useSendRoomMessage(slug);
  const edit = useEditRoomMessage();
  const react = useReactToRoomMessage();
  const remove = useDeleteRoomMessage();
  const moderate = useRemoveRoomMessage();
  const { data: moderation } = useCommunityModeration();

  useEffect(() => { setLive([]); }, [slug]);               // a new room starts from its own history

  // The newest copy of a message wins: new ones, edits, reactions, deletions and removals all come as the message.
  const keep = (message: RoomMessage | undefined) => {
    if (message) setLive((current) => [...current.filter((m) => m.id !== message.id), message]);
  };
  // #1084 (LU-20): once listening, the history asks again, for what was said before the subscription
  useTopic<RoomMessage>(topic.id ? `/topic/community/${topic.id}/messages` : null, (envelope) => keep(envelope.payload),
    { resync: () => void refetch() });
  // #1255: new and edited messages come per reader on /user/queue/community (so a block keeps them away from both
  // sides), naming their room; deletions stay on the room's topic. Both may carry a message: keep() keeps one per id.
  useTopic<RoomMessage & { topicId?: string }>(topic.id ? "/user/queue/community" : null, ({ type, payload }) => {
    if ((type === "message.created" || type === "message.updated") && payload?.topicId === topic.id) keep(payload);
  }, { resync: () => void refetch() });

  // History pages come newest page first; each page is oldest first. Live copies replace their history copies.
  const messages = useMemo(() => {
    const byId = new Map<number, RoomMessage>();
    [...(data?.pages ?? [])].reverse().forEach((page) => page?.items?.forEach((m) => byId.set(m.id ?? 0, m)));
    live.forEach((m) => byId.set(m.id ?? 0, { ...byId.get(m.id ?? 0), ...m }));
    return [...byId.values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)).filter((m) => !blocked.has(m.author?.id));
  }, [data, live, blocked]);
  const mine = (m: RoomMessage) => !!me?.id && m.author?.id === me.id;

  // #1080: a linked message: load older pages until it's there, then bring it into view, highlighted, with focus
  const reached = useRef(false);
  const [seeking, setSeeking] = useState(false);                  // the "Loading older messages…" row, after 1 s
  useEffect(() => {
    if (!target) return;
    const slow = setTimeout(() => { if (!reached.current) setSeeking(true); }, 1000);
    return () => clearTimeout(slow);
  }, [target]);
  useEffect(() => {
    if (!target || reached.current || isPending || isFetchingNextPage) return;
    const row = document.getElementById(`message-${target}`);
    const arrive = () => { reached.current = true; setSeeking(false); onArrived?.(); };
    if (row && messages.some((m) => m.id === target && !m.deleted)) {
      arrive();
      jumpTo(row);
    } else if (hasNextPage) {
      void fetchNextPage();                                      // older than what's loaded
    } else {
      arrive();
      toast("This message isn't available.");                    // deleted, removed again, or from someone blocked
    }
  }, [target, messages, isPending, hasNextPage, isFetchingNextPage, fetchNextPage, onArrived]);

  // IV2-3: a failed load says so with Try again, never "No messages yet"
  const failed = failedLoad(history, "the room's messages");
  if (failed) return failed;
  return (<>
    {seeking && <p role="status" className="px-3 py-1 text-center text-xs text-muted-foreground">Loading older messages…</p>}
    {/* One thread per room (#951): its draft, reply and unsent messages stay its own */}
    <ChatThread key={slug} label={`${isolate(topic.name)} room`} me={me ?? undefined} messages={messages} loading={isPending} resetKey={slug}
                older={{ has: !!hasNextPage, loading: isFetchingNextPage, load: fetchNextPage }}
                // R7F-3: no whole-list live region; the thread's one announcer reads new messages (AO-3)
                scrollProps={{ "aria-label": `${isolate(topic.name)} room` }}
                announceWhere={`in the ${isolate(topic.name)} room`}
                write={{
                  replies: true, attachments: true, placeholder: `Message ${isolate(topic.name)}…`, maxLength: MAX_MESSAGE_LENGTH,
                  send: async ({ body, mediaIds, replyTo }, clientNonce) =>
                    // errors: the thread shows "Not sent" with Retry
                    keep(await send.mutateAsync({ body, mediaIds, clientNonce, replyToId: replyTo?.id })),
                }}
                // errors: the thread toasts them and keeps the edit open
                edit={{ can: mine, save: async (m, body) => keep(await edit.mutateAsync({ messageId: m.id ?? 0, body })) }}
                // errors: the thread toasts them
                react={async (m, emoji, add) => keep(await react.mutateAsync({ messageId: m.id ?? 0, emoji, add }))}
                // errors: Undo brings it back with the error
                remove={{ can: mine, run: async (m) => { await remove.mutateAsync(m.id ?? 0); keep({ ...m, deleted: true }); } }}
                moderate={{
                  can: (m) => !mine(m) && !!moderation?.moderator,
                  // errors: the confirm dialog shows them
                  run: async (m) => { await moderate.mutateAsync(m.id ?? 0); keep({ ...m, deleted: true, hidden: true }); },
                }}
                report="ROOM_MESSAGE"
                empty={`No messages yet. Say hi to everyone in ${isolate(topic.name)}.`} />{/* CH-2 (#1666): first-run.md:36 */}
  </>);
}
