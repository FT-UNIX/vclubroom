import { HistoryIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { Button, buttonVariants } from "@/shared/ui/button";
import { toast } from "sonner";
import { jumpTo } from "@/shared/lib/jumpTo";
import {
  type ChatMessage, useChatLive, useChatMessages, useChatMessagesAround, useDeleteMessage, useEditMessage, useMarkChatRead, useReactToChatMessage,
  useSendMessage,
} from "./api";
import { ChatThread } from "./ChatThread";
import { sendChatTyping } from "./typing";
import { useTypingSignal, useTypists } from "@/shared/realtime/typing";
import { SystemRow } from "@/shared/ui/SystemRow";
import { useBlockedIds } from "@/features/profiles";
import { isolate } from "@/shared/lib/bidi";
import { readOnlyLine } from "@/shared/lib/readOnlyLine";

/** What the chat needs from the channel the space module found (ChannelView). */
export interface ChatChannel {
  id?: string;
  canWrite?: boolean;
  /** Archived, rather than only some roles may post (FM-1). */
  archived?: boolean;
  canModerate?: boolean;
  currentEra?: number;
  /** For screen readers' "5 new messages in the lounge channel." (#1223, CY-1). */
  name?: string;
}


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
  const [params, setParams] = useSearchParams();
  const era = params.get("era") ? Number(params.get("era")) : null;
  const viewingHistory = era !== null && era !== channel.currentEra;
  const live = useChatMessages(channelId, era);
  // #1125: ?message=<id> (a report's Open link) opens the chat at that message: the messages around it, older above and
  // newer by Show newer messages, until Jump to latest goes back to the live view
  const target = Number(params.get("message")) || undefined;
  const around = useChatMessagesAround(channelId, era, target);
  const anchored = !!target;
  const view = anchored ? around : live;
  const { data, isPending, isError, refetch, isRefetching, hasNextPage, fetchNextPage, isFetchingNextPage } = view;
  const [newSince, setNewSince] = useState(0);                 // live messages while reading at the message
  const leaveAnchor = useCallback((focusComposer: boolean) => {
    setParams((p) => { p.delete("message"); return p; }, { replace: true });
    setNewSince(0);
    // at the composer; with none (read-only, an earlier era, whose "latest" is its own last message), at the last message
    if (focusComposer) requestAnimationFrame(() => {
      const field = document.querySelector<HTMLElement>("[data-chat-footer] textarea");
      if (field) { field.focus(); return; }
      const rows = document.querySelectorAll<HTMLElement>("li[id^='message-']");
      const last = rows[rows.length - 1];
      if (!last) return;
      if (!last.hasAttribute("tabindex")) last.tabIndex = -1;
      last.focus();
    });
  }, [setParams]);
  const send = useSendMessage(channelId);
  const remove = useDeleteMessage(channelId);
  const { data: me } = useMe();
  // E24-S02: where I stopped reading, as it was when I came in: the "New" divider stays there until I leave.
  // Kept with its channel: moving to another chat channel keeps this component mounted (ChannelPage).
  const [stopped, setStopped] = useState<{ channelId?: string; at: number | null } | undefined>(undefined);
  const stoppedAt = stopped && stopped.channelId === channelId ? stopped.at : undefined;
  const { mutate: markRead } = useMarkChatRead();
  useEffect(() => {
    if (stoppedAt !== undefined || readFrom === undefined) return;
    setStopped({ channelId, at: readFrom });
  }, [readFrom, stoppedAt, channelId]);
  // The newest message actually seen (#1084: at the bottom of a visible tab), for marking read while reading and when
  // leaving (#376): one arriving unseen, or while scrolled up, isn't counted as read. Kept with its channel: switching
  // chat channels keeps this component mounted. Nothing is marked before where I stopped is captured (the divider).
  const lastSeen = useRef<{ channelId: string; id: number } | undefined>(undefined);
  const reading = stoppedAt !== undefined && !viewingHistory && !!channelId;
  const seenHere = () => (lastSeen.current?.channelId === channelId ? lastSeen.current.id : undefined);
  const onSeen = (id: number) => {
    lastSeen.current = { channelId, id };
    if (reading) markRead({ channelId, lastSeenMessageId: id });
  };
  useEffect(() => {
    if (!reading) return;
    const seen = seenHere();
    if (seen !== undefined) markRead({ channelId, lastSeenMessageId: seen });   // seen before the position was captured
    return () => {
      const last = seenHere();
      if (last !== undefined) markRead({ channelId, lastSeenMessageId: last });
    };
  }, [reading, channelId, markRead]);   // eslint-disable-line react-hooks/exhaustive-deps
  const blocked = useBlockedIds();
  const typists = useTypists(me?.id, blocked);                          // R9V-13: never across a block
  const typingSignal = useTypingSignal(useCallback(() => sendChatTyping(channelId), [channelId]));
  useChatLive(viewingHistory ? "" : channelId, (message) => {
    if (anchored) setNewSince((n) => n + 1);
    typists.stopped(message.author?.id);                     // their message ends their typing line
  }, typists.typing);

  const messages = [...(data?.pages ?? [])].reverse().flatMap((page) => page.items ?? []);
  // #1125: once the messages around it are in, show the target (centred, focused, highlighted for 2 s, the PT-14
  // pattern); a deleted one says so; one that isn't there (no access, another era) says it isn't available and the
  // live view comes back. A blocked author's message is shown collapsed, as anywhere, never refused.
  const jumped = useRef<number | undefined>(undefined);
  const { isFetchingPreviousPage, hasPreviousPage, fetchPreviousPage } = around;
  useEffect(() => {
    if (!target || jumped.current === target) return;
    if (around.isError) { jumped.current = target; toast("That message isn't available."); leaveAnchor(false); return; }
    if (around.isPending) return;
    jumped.current = target;
    const found = messages.find((m) => m.id === target);
    if (!found) { toast("That message isn't available."); leaveAnchor(false); return; }
    if (found.deleted) toast("That message was deleted.");
    requestAnimationFrame(() => {
      const row = document.getElementById(`message-${target}`);
      if (row) jumpTo(row);                                        // PT-14: centred, focused, highlighted 2 s
    });
    if (hasPreviousPage && !isFetchingPreviousPage) void fetchPreviousPage();   // what came after it, below
  }, [target, around.isError, around.isPending, messages, leaveAnchor, hasPreviousPage, isFetchingPreviousPage, fetchPreviousPage]);
  // The first message by someone else after where I stopped (only when I had a position: a first visit has no divider).
  const firstUnreadId = typeof stoppedAt === "number" && !viewingHistory
    ? messages.find((m) => (m.id ?? 0) > stoppedAt && !m.deleted && !(me?.id && m.author?.id === me.id))?.id
    : undefined;
  const edit = useEditMessage(channelId);
  const react = useReactToChatMessage(channelId);
  // Authors edit and delete their own, moderators remove anyone's; never in an earlier era (BR-15).
  const current = (m: ChatMessage) => m.era === channel.currentEra && !viewingHistory;
  const mine = (m: ChatMessage) => !!me?.id && m.author?.id === me.id;

  return (
    // One thread per channel (#951), not per era: an earlier era is read-only, and the channel's draft waits for it
    <ChatThread key={channelId} label="Chat" me={me ?? undefined} messages={messages} loading={isPending} resetKey={`${channelId}:${era}`}
                firstNewId={anchored ? undefined : firstUnreadId} anchored={anchored}
                failed={isError && !data && !anchored ? { retry: refetch, retrying: isRefetching } : undefined}
                onSeen={viewingHistory || anchored ? undefined : onSeen}           // reading at a message marks nothing read
                older={{ has: !!hasNextPage, loading: isFetchingNextPage, load: fetchNextPage }}
                newer={anchored ? { has: !!hasPreviousPage, loading: isFetchingPreviousPage, load: fetchPreviousPage } : undefined}
                aboveComposer={anchored && (
                  <div className="flex justify-center">
                    <Button variant="secondary" size="sm" onClick={() => leaveAnchor(true)}>
                      {newSince > 0 ? `Jump to latest · ${newSince} new ${newSince === 1 ? "message" : "messages"}` : "Jump to latest"}
                    </Button>
                  </div>
                )}
                announceWhere={!viewingHistory && (channel.name ? `in the ${isolate(channel.name)} channel` : "in this channel")}
                header={viewingHistory && (
                  <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2"><HistoryIcon className="size-4" aria-hidden="true" /> Era {era}: read-only history.</span>
                    <Link to="?" className={buttonVariants({ variant: "outline", size: "sm" })}>Back to era {channel.currentEra}</Link>
                  </div>
                )}
                system={(m) => m.systemKind ? <li><SystemRow kind={m.systemKind} person={m.author} body={m.body} at={m.createdAt} /></li> : null}
                write={channel.canWrite && !viewingHistory ? {
                  replies: true, attachments: true, onTyping: typingSignal.typed,
                  send: ({ body, mediaIds, replyTo }, clientNonce) => {
                    typingSignal.stop();
                    // errors: the thread shows "Not sent" with Retry
                    return send.mutateAsync({ body, mediaIds, clientNonce, replyToId: replyTo?.id });
                  },
                // FM-1 (#1455): in place of the composer, why only some members may post here; an archived channel keeps
                // its one banner (#1455 review)
                } : !viewingHistory && !channel.archived ? { note: readOnlyLine(channel.archived) } : undefined}
                closed={!viewingHistory && !channel.canWrite ? readOnlyLine(channel.archived) : undefined}
                typing={{ names: typists.names }}
                // errors: the thread toasts them and keeps the edit open
                edit={{ can: (m) => current(m) && mine(m) && !!channel.canWrite, save: (m, body) => edit.mutateAsync({ messageId: m.id ?? 0, body }) }}
                // errors: the thread toasts them
                react={channel.canWrite && !viewingHistory ? (m, emoji, add) => react.mutateAsync({ messageId: m.id ?? 0, emoji, add }) : undefined}
                // errors: Undo brings it back with the error
                remove={{ can: (m) => current(m) && mine(m) && !!channel.canWrite, run: (m) => remove.mutateAsync(m.id ?? 0) }}
                // errors: Undo brings it back with the error
                moderate={{ can: (m) => current(m) && !mine(m) && !!channel.canModerate, run: (m) => remove.mutateAsync(m.id ?? 0) }}
                report="MESSAGE"
                empty="No messages yet. Say hi." />
  );
}
