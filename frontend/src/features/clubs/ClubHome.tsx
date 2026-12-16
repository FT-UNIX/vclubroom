import { FileTextIcon, HashIcon } from "lucide-react";
import { useMe } from "@/features/auth";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { LazyEventDialog, UpcomingEvents, useEventDialogLoading } from "@/features/calendar";
import { ClubFeed } from "@/features/forum";
import { FeaturedGoalStrip, readOnlyLine } from "@/features/goals";
import { can, useMyMembership } from "@/features/membership";
import { useBusyChannels, useClubSpaces } from "@/features/spaces";
import { Markdown } from "@/shared/ui/Markdown";
import { useCurrentClub } from "./currentClub";
import { QuietClubNudge } from "./QuietClubNudge";

/**
 * /c/:slug, the club Home (E34-S04, U-08): the featured goal, where people are talking now, the next events, then
 * the latest posts of every channel you can read (E09-S05).
 */
export function ClubHome() {
  const club = useCurrentClub();
  const open = club.status === "ACTIVE" || club.status === "ARCHIVED";
  const { data: spaces } = useClubSpaces(open ? club.id ?? "" : "");
  const channels = new Map((spaces ?? []).flatMap((space) => (space.channels ?? []).map((channel) => [channel.id, { space, channel }])));

  function channelLabel(channelId: string) {
    const found = channels.get(channelId);
    return found && (
      <Link to={`/c/${club.slug}/s/${found.space.slug}/${found.channel.slug}`} className="hover:underline">
        {found.channel.name}
      </Link>
    );
  }

  const { data: membership } = useMyMembership(club.id ?? "", !!club.id);
  const member = !!membership?.member;
  const { data: me } = useMe();
  const [planning, setPlanning] = useState(false);
  const planLoading = useEventDialogLoading(planning);   // LD-1 (PT-30)
  const canPlan = club.status === "ACTIVE" && can(membership, "EVENT_MANAGE");
  const all = [...channels.values()].filter(({ channel }) => !channel.archived);
  const pathOf = (found?: (typeof all)[number]) => found && `/c/${club.slug}/s/${found.space.slug}/${found.channel.slug}`;
  const firstForum = pathOf(all.find(({ channel }) => channel.type === "FORUM"));
  // QS-3: where members can suggest something; a chat channel first, as it's where people talk
  const talk = all.find(({ channel }) => channel.type === "CHAT") ?? all[0];

  return (
    <div className="space-y-8">
      {club.status === "ACTIVE" && membership?.owner && club.id && club.slug && (
        <QuietClubNudge clubId={club.id} slug={club.slug} name={club.name ?? "This club"} writeTo={firstForum}
                        onPlan={canPlan ? () => setPlanning(true) : undefined} planBusy={planLoading} />
      )}
      {/* #1848: goals are the members' (and admins'): someone outside the club isn't asked for them, which was refused */}
      {open && (member || !!me?.admin) && club.id && club.slug && (
        <FeaturedGoalStrip clubId={club.id} slug={club.slug} readOnly={club.status === "ACTIVE" ? undefined : readOnlyLine(club.name, club.status)} />
      )}
      {/* Newcomers first meet what the club is about; members already know, and find it under About. */}
      {!member && (
        <section aria-labelledby="intro-heading" className="space-y-3 rounded-xl border bg-card p-4">
          <h2 id="intro-heading" className="font-bold">About this club</h2>
          {club.description
            ? <div className="line-clamp-6"><Markdown>{club.description}</Markdown></div>
            : <p className="text-sm text-muted-foreground">No description yet.</p>}
          <Link to={`/c/${club.slug}/about`} className="inline-flex items-center text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11">More about the club</Link>
        </section>
      )}
      {open && club.id && <BusyNow clubId={club.id} slug={club.slug ?? ""} />}
      {open && club.id && (
        <section aria-labelledby="next-heading">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="next-heading" className="font-display text-[1.625rem] leading-none font-normal">Next events</h2>
            <Link to={`/c/${club.slug}/events`} className="inline-flex items-center text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11">All events</Link>
          </div>
          <UpcomingEvents clubId={club.id}
            suggest={member && club.status === "ACTIVE" && talk ? { name: talk.channel.name ?? "", to: pathOf(talk)! } : undefined} />
        </section>
      )}
      {open && club.id && (
        <section aria-labelledby="feed-heading" className="space-y-3">
          <h2 id="feed-heading" className="font-display text-[1.625rem] leading-none font-normal">Latest posts</h2>
          <ClubFeed clubId={club.id} era={null} channelLabel={channelLabel}
            empty={{ title: "No posts yet", description: "Posts from the club's channels show up here." }} />
        </section>
      )}
      {canPlan && club.id && <LazyEventDialog clubId={club.id} open={planning} onOpenChange={setPlanning} />}
    </div>
  );
}

/** The channels with the most people writing in the last hour (E34-S04): where to jump in. Hidden when it's quiet. */
function BusyNow({ clubId, slug }: { clubId: string; slug: string }) {
  const { data: busy } = useBusyChannels(clubId);
  const rows = (busy ?? []).slice(0, 3);
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="busy-heading">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 id="busy-heading" className="font-display text-[1.625rem] leading-none font-normal">Busy now</h2>
        <Link to={`/c/${slug}/channels`} className="inline-flex items-center text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11">All channels</Link>
      </div>
      <ul className="divide-y">
        {rows.map((row) => {
          const Icon = row.kind === "CHAT" ? HashIcon : FileTextIcon;
          const people = row.peopleLastHour ?? 0;
          return (
            <li key={row.channelId}>
              <Link to={`/c/${slug}/s/${row.spaceSlug}/${row.channelSlug}`} className="flex min-h-12 items-center gap-3 py-1.5 hover:bg-muted/50">
                <Icon aria-hidden="true" className="size-[18px] shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 line-clamp-2 break-words font-semibold">{row.name}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {people} {people === 1 ? "person" : "people"} · last hour
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
