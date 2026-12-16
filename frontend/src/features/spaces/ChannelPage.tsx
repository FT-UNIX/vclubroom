import { ArchiveIcon, ChevronLeftIcon, SearchXIcon } from "lucide-react";
import { useShortScreen } from "@/shared/lib/visualViewport";
import { useOutletContext, useParams } from "@/shared/navigation";
import { ChatRoom, useChatUnread } from "@/features/chat";
import { ChannelFeed } from "@/features/forum";
import { Badge } from "@/shared/ui/badge";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useArchivedNotice, useChannel, useClubSpaces, useManagedSpaces } from "./api";
import { formatDate } from "@/shared/lib/dates";
import { Link } from "@/shared/navigation";
import { ChannelIcon } from "./ChannelIcon";
import { ErrorState } from "@/shared/ui/ErrorState";
import { FILL } from "@/shared/chat";
import { cn } from "@/shared/lib/utils";
import { ApiError } from "@/shared/api/errors";
import { PublicSpaceNote } from "./PublicSpaceNote";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { isolate } from "@/shared/lib/bidi";

/**
 * /c/:slug/s/:spaceSlug/:channelSlug: finds the channel in the club's spaces, then shows the forum or the chat.
 * The club comes from the club frame's outlet context (importing the clubs feature would create an import cycle:
 * clubs imports spaces for the sidebar).
 */
export function ChannelPage() {
  const club = useOutletContext<{ id?: string; slug?: string; name?: string; status?: string; joinPolicy?: string; hidden?: boolean }>();
  const short = useShortScreen();
  const { spaceSlug, channelSlug } = useParams();
  const { data: spaces, isError, refetch, isRefetching } = useClubSpaces(club.id ?? "");
  const find = (list?: typeof spaces) => list?.flatMap((space) => (space.channels ?? []).map((channel) => ({ ...channel, archived: channel.archived || space.archived })))
    .find((channel) => channel.spaceSlug === spaceSlug && channel.slug === channelSlug);
  // E47-S03: not in the sidebar may mean archived. Owners, space managers and admins read it, read-only; others who
  // could read it before get a notice of what it was, so links, notifications and feed items never dead-end.
  const inSidebar = find(spaces);
  const managed = useManagedSpaces(spaces && !inSidebar ? (club.id ?? "") : "");
  const withArchived = managed.data;
  const listed = inSidebar ?? find(withArchived);
  const notice = useArchivedNotice(club.id ?? "", spaceSlug ?? "", channelSlug ?? "", !!withArchived && !listed);
  const { data: fresh } = useChannel(listed?.id ?? "", !!listed?.id);
  const { data: chatUnread } = useChatUnread(club.id ?? "");
  // #1183: the tab names the channel, as each kind reads: "#random · Chess Club", "Ideas (forum) · Chess Club"
  const titled = fresh ?? listed;
  usePageTitle(titled?.name ? channelTitle(titled.name, titled.type) : null, club.name);

  if (isError && !spaces) return <ErrorState what="this channel" onRetry={refetch} retrying={isRefetching} />;
  // #1288: someone who isn't (or is no longer) a member gets no managed list and no notice (403/404); that's "isn't
  // available", never an endless spinner. F392-1: any other failure, or a load waiting while offline, couldn't load
  const lookups = !inSidebar ? [managed, ...(!listed ? [notice] : [])] : [];
  const refused = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404);
  const broken = lookups.find((q) => (q.isError && !refused(q.error)) || (q.isPending && q.fetchStatus === "paused"));
  if (spaces && broken) return <ErrorState what="this channel" onRetry={() => void broken.refetch()} retrying={broken.isRefetching} />;
  const unreachable = !inSidebar && (managed.isError || (!listed && notice.isError));
  if (spaces && unreachable) return <ChannelUnavailable clubSlug={club.slug} />;
  if (!spaces || (!inSidebar && !withArchived) || (!listed && notice.isPending)) return <FullPageSpinner />;
  if (!listed && notice.data) {
    return (
      <EmptyState icon={ArchiveIcon} title="This channel was archived"
                  description={`${isolate(notice.data.name)} in ${isolate(notice.data.spaceName)}${club.name ? `, ${isolate(club.name)}` : ""}, was archived${notice.data.archivedAt ? ` on ${formatDate(notice.data.archivedAt)}` : ""}. Its messages are kept, but only the club's owners can open it.`}
                  action={club.slug && <Link to={`/c/${club.slug}`} className={buttonVariants({ variant: "outline" })}>Open the club</Link>} />
    );
  }
  if (!listed) return <ChannelUnavailable clubSlug={club.slug} />;
  const archived = !!(listed.archived || fresh?.archived);
  const base = fresh ?? listed;
  const channel = { ...base, archived, canWrite: base.canWrite && !archived };
  return (
    <div className={cn(channel.type === "CHAT" ? cn(FILL, "gap-2") : "space-y-4")}>
      {/* PW-69 (#1074): in a chat on a phone (or a short screen), the back link, the name and the space are one 48 px row */}
      {/* M-5 (#1725, PT-8b): at large text on phones the title gets its own row; the space line wraps under it */}
      <header className={cn("flex items-center gap-2 max-lg:large-text:flex-wrap", channel.type === "CHAT" ? "min-h-12 shrink-0" : "flex-wrap border-b pb-3")}>
        {channel.type === "CHAT" && club.slug && (
          <Link to={`/c/${club.slug}/channels`} aria-label={`${isolate(club.name ?? "The club")} · Channels`}
                className={cn("-ml-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring", !short && "md:hidden")}>
            <ChevronLeftIcon aria-hidden="true" className="size-5" />
          </Link>
        )}
        <ChannelIcon type={channel.type} className="size-5 shrink-0 text-muted-foreground" />
        <h2 translate="no" title={channel.type === "CHAT" ? channel.name : undefined}
            className={cn("text-lg font-semibold wrap-anywhere max-lg:large-text:min-w-0 max-lg:large-text:flex-1 max-lg:large-text:wrap-break-word",
                          channel.type === "CHAT" && "min-w-0 line-clamp-2 max-lg:large-text:line-clamp-3")}>{channel.name}</h2>
        <span className={cn("text-sm text-muted-foreground max-lg:large-text:basis-full", channel.type === "CHAT" && "min-w-0 truncate")}>in {isolate(channel.spaceName)}</span>
        {!channel.canWrite && !channel.archived && <Badge variant="secondary">Read-only</Badge>}
      </header>
      {channel.archived && (
        <p role="status" className="flex shrink-0 items-center gap-2 rounded-xl bg-muted px-4 py-3 text-sm">
          <ArchiveIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          This channel is archived. You can read it, but nothing new can be posted.
        </p>
      )}
      {!channel.archived && (() => {
        const space = spaces.find((s) => s.slug === spaceSlug);
        return <PublicSpaceNote club={club} spaceId={space?.id} readLevel={space?.readLevel} channelName={channel.name} />;
      })()}
      {channel.type === "CHAT"
        // One room per channel (#951): its own sent nonces and announcements, never the last channel's
        ? <ChatRoom key={channel.id} channel={channel} readFrom={chatUnread ? (chatUnread.find((c) => c.channelId === channel.id)?.lastReadMessageId ?? null) : undefined} />
        : <ChannelFeed channel={channel} />}
    </div>
  );
}

/**
 * S-3: missing, deleted or not yours to read all say the same, with the way back to the club as the empty state's
 * outline button (DO-7: 44 px on touch, never an inline link).
 */
function ChannelUnavailable({ clubSlug }: { clubSlug?: string }) {
  return (
    <EmptyState icon={SearchXIcon} title="This channel isn't available."
                action={clubSlug && <Link to={`/c/${clubSlug}`} className={buttonVariants({ variant: "outline" })}>Open the club</Link>} />
  );
}

/** A channel in a tab title: chat channels with their #, others with their kind ("Lounge (voice)" when voice comes). */
export function channelTitle(name: string, type?: string): string {
  if (type === "CHAT") return `#${name}`;
  return `${name} (${(type ?? "forum").toLowerCase()})`;
}
