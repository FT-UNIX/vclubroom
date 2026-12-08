import { SearchXIcon } from "lucide-react";
import { useOutletContext, useParams } from "react-router";
import { ChatRoom, useChatUnread } from "@/features/chat";
import { ChannelFeed } from "@/features/forum";
import { Badge } from "@/shared/ui/badge";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useChannel, useClubSpaces } from "./api";
import { ChannelIcon } from "./ChannelIcon";
import { ErrorState } from "@/shared/ui/ErrorState";
import { FILL } from "@/shared/chat";
import { cn } from "@/shared/lib/utils";

/**
 * /c/:slug/s/:spaceSlug/:channelSlug: finds the channel in the club's spaces, then shows the forum or the chat.
 * The club comes from the club frame's outlet context (importing the clubs feature would create an import cycle:
 * clubs imports spaces for the sidebar).
 */
export function ChannelPage() {
  const club = useOutletContext<{ id?: string }>();
  const { spaceSlug, channelSlug } = useParams();
  const { data: spaces, isError, refetch, isRefetching } = useClubSpaces(club.id ?? "");
  const listed = spaces?.flatMap((space) => space.channels ?? [])
    .find((channel) => channel.spaceSlug === spaceSlug && channel.slug === channelSlug);
  const { data: fresh } = useChannel(listed?.id ?? "", !!listed?.id);
  const { data: chatUnread } = useChatUnread(club.id ?? "");

  if (isError && !spaces) return <ErrorState what="this channel" onRetry={refetch} retrying={isRefetching} />;
  if (!spaces) return <FullPageSpinner />;
  if (!listed) {
    return <EmptyState icon={SearchXIcon} title="Channel not found" description="It does not exist, or you cannot read it." />;
  }
  const channel = fresh ?? listed;
  return (
    <div className={cn(channel.type === "CHAT" ? cn(FILL, "gap-3") : "space-y-4")}>
      <header className={cn("flex flex-wrap items-center gap-2", channel.type === "CHAT" ? "shrink-0" : "border-b pb-3")}>
        <ChannelIcon type={channel.type} className="size-5 text-muted-foreground" />
        <h2 className="text-lg font-semibold">{channel.name}</h2>
        <span className="text-sm text-muted-foreground">in {channel.spaceName}</span>
        {!channel.canWrite && <Badge variant="secondary">Read-only</Badge>}
      </header>
      {channel.type === "CHAT"
        ? <ChatRoom channel={channel} readFrom={chatUnread ? (chatUnread.find((c) => c.channelId === channel.id)?.lastReadMessageId ?? null) : undefined} />
        : <ChannelFeed channel={channel} />}
    </div>
  );
}
