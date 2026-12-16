import { CountBadge } from "@/shared/ui/CountBadge";
import { CURRENT_ROW } from "@/shared/ui/currentMark";
import { useQueryClient } from "@tanstack/react-query";
import { LockIcon } from "lucide-react";
import { NavLink } from "@/shared/navigation";
import { useChatUnread } from "@/features/chat";
import { useForumUnread } from "@/features/forum";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { cn } from "@/shared/lib/utils";
import { useClubSpaces } from "./api";
import { ChannelIcon } from "./ChannelIcon";
import { ErrorState } from "@/shared/ui/ErrorState";
import type { ReactNode } from "react";
import { Skeleton } from "@/shared/ui/skeleton";

const channelClass = ({ isActive }: { isActive: boolean }) => cn(
  "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors hover:bg-muted",
  isActive ? cn(CURRENT_ROW, "font-medium") : "text-muted-foreground",   // UXW-41: the club rail's current channel
);

/** E24-S02: what's new in a channel since I last opened it; nothing for the open one (it's on screen). */
function UnreadBadge({ count }: { count: number }) {
  return <CountBadge count={count} label={`${count > 99 ? "99+" : count} unread`} />;
}

/**
 * #376: a channel's badge moves while I'm elsewhere in the club. Its live topic says something new arrived; the club's
 * counts are fetched again (they leave out my own posts and messages, and people I blocked).
 */
function LiveUnread({ channelId, type, clubId }: { channelId: string; type?: string; clubId: string }) {
  const queryClient = useQueryClient();
  const chat = type === "CHAT";
  useTopic(channelId ? `/topic/channels/${channelId}/${chat ? "messages" : "posts"}` : null, ({ type: event }) => {
    if (event === "message.created" || event === "post.created") {
      void queryClient.invalidateQueries({ queryKey: [chat ? "chat-unread" : "forum-unread", clubId] });
    }
  });
  return null;
}

/**
 * The club's readable spaces and their channels (08-frontend §9.2); 🔒 marks spaces that are not public. VC-1: a
 * skeleton while they load, and `empty` (the caller's words) when none is readable, never a blank.
 */
export function SpaceSidebar({ clubId, clubSlug, empty = null }: { clubId: string; clubSlug: string; empty?: ReactNode }) {
  const { data: spaces, isPending, isError, refetch, isRefetching } = useClubSpaces(clubId);
  const { data: forumUnread } = useForumUnread(clubId);
  const { data: chatUnread } = useChatUnread(clubId);
  const unread = new Map([...(forumUnread ?? []), ...(chatUnread ?? [])].map((c) => [c.channelId, c.unread ?? 0]));
  if (isError && !spaces) return <ErrorState compact what="the channels" onRetry={refetch} retrying={isRefetching} />;
  if (isPending) {
    return <div aria-busy="true" className="mt-4 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-7" />)}</div>;
  }
  if (!spaces?.length) return <>{empty}</>;
  return (
    <nav aria-label="Spaces" className="mt-4 space-y-4">
      {spaces.map((space) => (
        <div key={space.id}>
          <p className="flex items-center gap-1.5 px-3 pb-1 font-mono text-xs text-muted-foreground lowercase">
            {space.name}
            {space.readLevel !== "PUBLIC" && (
              <>
                <LockIcon className="size-3" aria-hidden="true" />
                <span className="sr-only">(restricted)</span>
              </>
            )}
          </p>
          <ul>
            {space.channels?.map((channel) => (
              <li key={channel.id}>
                <NavLink to={`/c/${clubSlug}/s/${space.slug}/${channel.slug}`} className={channelClass}>
                  {({ isActive }) => (
                    <>
                      <ChannelIcon type={channel.type} />
                      <span translate="no" className="min-w-0 flex-1 line-clamp-2 break-words">{channel.name}</span>
                      {!isActive && <UnreadBadge count={unread.get(channel.id) ?? 0} />}
                      {!isActive && channel.id && <LiveUnread channelId={channel.id} type={channel.type} clubId={clubId} />}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
