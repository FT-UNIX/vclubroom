import { ArrowLeftIcon, MessageSquareOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useMe } from "@/features/auth";
import { ChatThread } from "@/features/chat";
import { ApiError } from "@/shared/api/errors";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Skeleton } from "@/shared/ui/skeleton";
import { useConversationTyping, flatten, useChangeDirectMessage, useConversation, useDirectMessages, useMarkConversationRead, useReactToDirectMessage,
  useSendDirectMessage } from "./api";
import { GroupPanel } from "./GroupPanel";
import { conversationName } from "./names";
import { AccountLabel } from "@/shared/ui/AccountLabel";

/**
 * /messages/:id (E27-S02): one conversation. Older messages load on demand; a "New" divider marks where I had stopped
 * reading when I opened it; what's shown counts as read. Read-only when we can no longer message each other.
 * E58-S01: in the shared ChatView, full height, grouped by person with day separators; on phones without the tab bar.
 */
export function ConversationPage() {
  const { id = "" } = useParams();
  const { data: conversation, error, isPending } = useConversation(id);
  const messages = useDirectMessages(id);
  const { data: me } = useMe();
  const send = useSendDirectMessage(id);
  const typing = useConversationTyping(id, me?.id);
  const change = useChangeDirectMessage(id);
  const { mutate: markRead } = useMarkConversationRead(id);
  const [stoppedAt, setStoppedAt] = useState<{ id: string; at: number | null } | null>(null);
  usePageTitle(conversationName(conversation), "Messages");

  const list = flatten(messages.data);
  const lastId = list.at(-1)?.id;
  const react = useReactToDirectMessage(id);

  // Where I had stopped, captured once per conversation before anything marks it read.
  useEffect(() => {
    if (conversation && stoppedAt?.id !== id) setStoppedAt({ id, at: conversation.lastReadMessageId ?? null });
  }, [conversation, id, stoppedAt?.id]);

  // What's on screen is read: the newest message shown, now and whenever a new one arrives.
  useEffect(() => {
    if (typeof lastId === "number") markRead(lastId);
  }, [lastId, markRead]);

  if (isPending) return <Skeleton className="h-64 max-w-2xl" />;
  if (error instanceof ApiError && error.status === 404) {
    return <EmptyState icon={MessageSquareOffIcon} title="Conversation not found" description="It doesn't exist, or you're not in it." />;
  }
  if (!conversation) return <EmptyState icon={MessageSquareOffIcon} title="Couldn't load this conversation" description="Please try again." />;

  const stopped = stoppedAt?.id === id ? stoppedAt.at : undefined;
  const firstNewId = stopped === undefined ? undefined
    : list.find((m) => (m.id ?? 0) > (stopped ?? 0) && m.author?.id !== me?.id && !m.deleted && !m.system)?.id;

  const header = (
    <header className="flex items-center gap-2">
      <Link to="/messages" aria-label="All messages" className={buttonVariants({ variant: "ghost", size: "icon" })}><ArrowLeftIcon /></Link>
      {conversation.picture?.url && <img src={conversation.picture.url} alt="" className="size-9 shrink-0 rounded-lg object-cover" />}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg font-semibold">
          {conversation.title ?? (conversation.people ?? []).map((p, i) => (
            <span key={p.id}>{i > 0 && ", "}<PersonLink login={p.login} name={p.displayName} /><AccountLabel label={p.label} /></span>
          ))}
        </h1>
        {conversation.description && <p className="truncate text-sm text-muted-foreground" title={conversation.description}>{conversation.description}</p>}
      </div>
      {conversation.kind === "GROUP" && <GroupPanel conversation={conversation} meId={me?.id} />}
    </header>
  );

  const mine = (m: { author?: { id?: string } }) => !!me?.id && m.author?.id === me.id;
  const people = conversation.people ?? [];

  return (
    <ChatThread label={`Conversation: ${conversationName(conversation)}`} hideTabsOnPhone header={header}
                me={me ?? undefined} messages={list.map((m) => ({ ...m, mentions: m.mentions ?? people }))} resetKey={id} firstNewId={firstNewId}
                older={{ has: !!messages.hasNextPage, loading: messages.isFetchingNextPage, load: messages.fetchNextPage }}
                // E27-S03: who joined, left, was removed, or renamed it
                system={(m) => m.system ? <li className="py-1 text-center text-xs text-muted-foreground italic">{m.body}</li> : null}
                write={conversation.canWrite ? {
                  replies: true, attachments: true, onTyping: typing.typed,
                  people: conversation.kind === "GROUP" ? people.filter((p) => p.id !== me?.id) : undefined,
                  send: ({ body, mediaIds, replyTo }, clientNonce) => {
                    typing.stop();
                    // errors: the thread shows "Not sent" with Retry
                    return send.mutateAsync({ body, mediaIds, clientNonce, replyToId: replyTo?.id });
                  },
                } : { note: "You can't send messages here anymore. You can still read the conversation and remove your own messages." }}
                typing={{ names: typing.names }}
                // errors: the thread toasts them and keeps the edit open
                edit={{ can: (m) => mine(m) && !!conversation.canWrite, save: (m, body) => change.mutateAsync({ messageId: m.id ?? 0, body }) }}
                // errors: the thread toasts them
                react={(m, emoji, add) => react.mutateAsync({ messageId: m.id ?? 0, emoji, add })}
                // errors: Undo brings it back with the error
                remove={{ can: mine, run: (m) => change.mutateAsync({ messageId: m.id ?? 0 }) }}
                report="DIRECT_MESSAGE"
                empty="No messages yet. Say hello." />
  );
}
