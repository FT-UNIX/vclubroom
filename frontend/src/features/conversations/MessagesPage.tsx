import { MessagesSquareIcon } from "lucide-react";
import { Link } from "react-router";
import { formatDateTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Badge } from "@/shared/ui/badge";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useMe } from "@/features/auth";
import { type DirectMessage, useConversations } from "./api";
import { plainText } from "@/shared/chat";
import { conversationName } from "./names";
import { NewMessageButton } from "./NewMessageButton";
import { ErrorState } from "@/shared/ui/ErrorState";

/** The list's last line: the text, or what was sent ("Sent 3 photos"), with "You: " when it's mine (E38-S02 review). */
export function preview(message: DirectMessage, myId: string | undefined): string {
  const mine = !!myId && message.author?.id === myId;
  let text = plainText(message.body, message.mentions);
  if (!text) {
    const media = message.media ?? [];
    const kinds = new Set(media.map((m) => m.kind));
    const n = media.length;
    const what = kinds.size !== 1 ? (n === 1 ? "an attachment" : `${n} attachments`)
      : kinds.has("VIDEO") ? (n === 1 ? "a video" : `${n} videos`)
      : kinds.has("AUDIO") ? (n === 1 ? "an audio clip" : `${n} audio clips`)
      : n === 1 ? "a photo" : `${n} photos`;
    text = `Sent ${what}`;
  }
  return mine ? `You: ${text}` : text;
}

/** /messages (E27-S02): my conversations, the most recently active first, each with what I haven't read. */
export function MessagesPage() {
  usePageTitle("Messages");
  const { data, isPending, isError, refetch, isRefetching } = useConversations();
  const { data: me } = useMe();
  const conversations = Array.isArray(data) ? data : [];
  return (
    <>
      <PageHeader title="Messages" actions={<NewMessageButton />} />
      {isPending ? <Skeleton className="h-40 max-w-2xl" /> : isError && !data ? (
        <ErrorState what="your conversations" onRetry={refetch} retrying={isRefetching} />
      ) : conversations.length === 0 ? (
        <EmptyState icon={MessagesSquareIcon} title="No messages yet"
                    description="Message a friend from here or from their profile. Members of your clubs can message you too if you allow it in Settings." />
      ) : (
        <ul aria-label="Conversations" className="max-w-2xl divide-y rounded-xl border">
          {conversations.map((c) => {
            const name = conversationName(c);
            const last = c.lastMessage;
            return (
              <li key={c.id}>
                <Link to={`/messages/${c.id}`} className="flex items-center gap-3 p-3 hover:bg-accent">
                  <ClubAvatar name={name} url={c.picture?.url ?? c.people?.[0]?.avatarUrl} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{name}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {last ? (last.deleted ? "Message removed" : preview(last, me?.id)) : "No messages yet"}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {c.lastMessageAt && <span className="text-xs text-muted-foreground">{formatDateTime(c.lastMessageAt)}</span>}
                    {(c.unread ?? 0) > 0 && <Badge aria-label={`${c.unread} unread`}>{(c.unread ?? 0) >= 100 ? "99+" : c.unread}</Badge>}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
