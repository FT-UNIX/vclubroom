import { CalendarIcon, MessageSquareTextIcon, NewspaperIcon, SparklesIcon, UserPlusIcon } from "lucide-react";
import { Link, useSearchParams } from "@/shared/navigation";
import { CommunityTab } from "@/features/community";
import { CustomEmojiProvider } from "@/features/emoji";
import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { MarkdownWords } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Skeleton } from "@/shared/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useFeed, type FeedItem } from "./api";
import { personName } from "@/shared/lib/bidi";
import { ErrorState } from "@/shared/ui/ErrorState";

const ICONS = {
  POSTED: MessageSquareTextIcon,
  SCHEDULED_EVENT: CalendarIcon,
  JOINED_CLUB: UserPlusIcon,
  NEW_CLUB: SparklesIcon,
} as const;

/** What the card says happened, before the club's name. */
function verb(item: FeedItem) {
  switch (item.kind) {
    case "POSTED": return "posted in";
    case "SCHEDULED_EVENT": return "scheduled an event in";
    case "JOINED_CLUB": return "joined";
    default: return "started a new club:";
  }
}

function FeedCard({ item }: { item: FeedItem }) {
  const Icon = ICONS[item.kind ?? "POSTED"];
  const name = personName(item.actor);
  const hasTitle = (item.kind === "POSTED" || item.kind === "SCHEDULED_EVENT") && item.title;
  return (
    <li className="flex gap-3 p-4">
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm">
          <PersonLink login={item.actor?.login} name={name} className="font-medium" />{" "}
          {verb(item)}{" "}
          <Link to={`/clubs/${item.clubSlug}/about`} className="font-medium hover:underline">{item.clubName}</Link>
          {item.friend && <span className="ml-2 text-xs text-muted-foreground">· friend</span>}
        </p>
        {hasTitle && (
          <Link to={item.link ?? "#"} className="block font-medium break-words hover:underline">{item.title}</Link>
        )}
        {item.kind === "POSTED" && item.excerpt && (
          // Excerpts are Markdown: show their words, not the ** and _ around them.
          <p className="line-clamp-2 text-sm text-muted-foreground break-words">
            {/* E39-S02: the post's own club emoji (only clubs I'm in answer with a set) */}
            <CustomEmojiProvider clubId={item.clubId ?? ""} label={item.clubName ?? "Club"} enabled={!!item.clubId}>
              <MarkdownWords>{item.excerpt}</MarkdownWords>
            </CustomEmojiProvider>
          </p>
        )}
        <p className="text-xs text-muted-foreground"><time suppressHydrationWarning dateTime={item.at} title={item.at ? formatDateTime(item.at) : undefined}>{item.at ? formatRelative(item.at) : ""}</time></p>
      </div>
    </li>
  );
}

/** /feed (E30-S02): what's new in my clubs, new clubs, and what my friends share, newest first. */
export function FeedPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "community" ? "community" : "for-you";
  return (
    <>
      <PageHeader title="Feed" description={tab === "community"
        ? "Everyone on Clubroom: post, reply and meet people beyond your clubs."
        : "New posts and events in your clubs, new clubs, and what your friends are up to."} />
      <Tabs value={tab} onValueChange={(value) => setParams(value === "community" ? { tab: "community" } : {}, { replace: true })} className="mb-4">
        <TabsList>
          <TabsTrigger value="for-you">For you</TabsTrigger>
          <TabsTrigger value="community">Community</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "community" ? <CommunityTab /> : <ForYou />}
    </>
  );
}

/** The For you list (E30-S02): my clubs, new clubs and my friends' shared activity. Also the end of the member Home. */
export function ForYou() {
  const { data, isPending, isError, refetch, isRefetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useFeed();
  const items = data?.pages.flatMap((p) => p?.items ?? []) ?? [];
  return (
    <>
      {isPending ? <Skeleton className="h-40 max-w-2xl" /> : isError && !data ? (
        <ErrorState what="your feed" onRetry={refetch} retrying={isRefetching} />
      ) : items.length === 0 ? (
        <EmptyState icon={NewspaperIcon} title="Nothing here yet"
                    description={<>Join some clubs or add friends, and what they do shows up here. <Link to="/clubs" className="text-link underline underline-offset-4">Browse clubs</Link></>} />
      ) : (
        <div className="max-w-2xl space-y-4">
          <ul aria-label="Feed" className="divide-y rounded-xl border">
            {items.map((item) => <FeedCard key={item.id} item={item} />)}
          </ul>
          {hasNextPage && (
            <Button variant="outline" onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }} aria-disabled={isFetchingNextPage || undefined}>
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
