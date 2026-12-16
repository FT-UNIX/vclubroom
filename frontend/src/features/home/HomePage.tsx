import { cn } from "@/shared/lib/utils";
import type * as TooltipModule from "@/shared/ui/tooltip";
import { CountBadge } from "@/shared/ui/CountBadge";
import { ArrowRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { homeRange, placeOf, useCampusCalendar, useNextEvents } from "@/features/calendar";
import { useChatUnread } from "@/features/chat";
import { useMyClubRequests } from "@/features/clubs";
import { ForYou } from "@/features/feed";
import { HomeCards } from "./HomeCards";
import { TodayStrip } from "@/features/goals";
import { useForumUnread } from "@/features/forum";
import { formatDate, formatDayLabel, formatDayOfMonth, formatTime, formatWeekday } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { buttonVariants } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Duck } from "@/shared/ui/Duck";
import { Skeleton } from "@/shared/ui/skeleton";
import { type MyClub, useMyClubs } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Loading } from "@/shared/ui/Loading";
import { isolate } from "@/shared/lib/bidi";
import { useNow } from "@/shared/lib/useNow";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * The member Home (E34-S03, U-07): today's check-ins and what's due (E36), what is happening now, my clubs with unread counts, what's next, then For you.
 * Phones read it top to bottom; laptops move My clubs and Next up into a side column.
 */
export function HomePage() {
  usePageTitle("Home");
  const { hash } = useLocation();
  useEffect(() => {   // old /feed links land on #for-you
    if (hash === "#for-you") document.getElementById("for-you")?.scrollIntoView();
  }, [hash]);
  const { data: me } = useMe();
  const firstName = (me?.displayName || me?.login || "").split(/\s+/)[0];
  // Rounded to the hour, so the query key stays the same while the page is open (and the server prefetched it, PF-1)
  const { data: events, isPending: eventsPending, isError: eventsFailed, refetch: retryEvents } = useCampusCalendar("mine", homeRange());
  const now = useNow();                        // HO-1: a minute's tick, no refetch (the key is rounded to the hour)
  const scheduled = (events ?? []).filter((e) => e.status === "SCHEDULED" && e.start && e.end);
  const live = scheduled.filter((e) => Date.parse(e.start!) <= now && now < Date.parse(e.end!));
  const next = scheduled.filter((e) => Date.parse(e.start!) > now).slice(0, 3);

  // One copy of each section: phones read them in DOM order; laptops put My clubs and Next up in a side column.
  return (
    // #1848 (CLS 0.130 at 360 on slow 3G): at least a screen tall, so the footer starts below the fold and doesn't move in
    // view as the sections load (most of the shift)
    // 55-2 (#1855 review): content-start, so in one column the rows keep their own heights instead of stretching to fill
    // min-h-dvh while For you is short, which then moved My clubs and Next up 87 px (CLS 0.18 at 390)
    <div className="grid min-h-dvh content-start items-start gap-8 lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[auto_1fr] lg:gap-x-10">
      <div className="flex min-w-0 flex-col gap-8">
        <h1 className="font-display text-5xl leading-[0.95] font-normal sm:text-6xl">
          Hey{firstName ? `, ${firstName}` : ""}
          <span aria-hidden="true" className="ml-1 inline-block h-[0.8em] w-[0.4em] translate-y-[0.06em] bg-duck motion-safe:animate-[ns-blink_1.1s_steps(1)_infinite]" />
        </h1>
        {/* LY-8 (#1208): at most two cards, in one fixed order */}
        <HomeCards />
        <TodayStrip />
        {/* R7F-11: one region for every live event; each names itself with a heading, and its link says which */}
        {live.length > 0 && (
          <section aria-label="Happening now" className="flex flex-col gap-4">
            {live.map((event) => (
              <div key={event.id} className="max-w-2xl rounded-xl border-2 border-dashed border-duck bg-card p-4">
                <p className="flex items-center gap-2 font-mono text-xs text-live-ink">
                  <span aria-hidden="true" className="size-2 bg-live motion-safe:animate-pulse" />
                  happening now · {event.clubName}
                </p>
                <h2 className="mt-1 text-[1.0625rem] font-bold">{event.title}</h2>
                <p className="font-mono text-xs text-muted-foreground">
                  {/* ED-3: where to go, first */}
                  {placeOf(event) ? `${placeOf(event)} · ` : ""}{event.going ? `${event.going} going · ` : ""}until {timeOf(event.end!)}
                </p>
                <Link to={`/events/${event.id}`} aria-label={`Open event: ${isolate(event.title)}`}
                      className={buttonVariants({ variant: "primary", className: "mt-3" })}>Open event</Link>
              </div>
            ))}
          </section>
        )}
      </div>
      <aside className="flex min-w-0 flex-col gap-8 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:gap-6">
        <MyClubs />
        <NextUp events={next} pending={eventsPending} failed={eventsFailed && !events} onRetry={retryEvents} />
      </aside>
      <section id="for-you" aria-labelledby="for-you-title" className="min-w-0 scroll-mt-20 lg:col-start-1 lg:row-start-2">
        <h2 id="for-you-title" className="mb-3 font-display text-[1.75rem] leading-none font-normal">For you</h2>
        <ForYou />
      </section>
    </div>
  );
}

function SectionHead({ title, more }: { title: string; more?: { to: string; label: string } }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 className="font-display text-[1.75rem] leading-none font-normal">{title}</h2>
      {more && <Link to={more.to} className="inline-flex items-center text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11">{more.label}</Link>}
    </div>
  );
}

function MyClubs() {
  const { data: clubs, isPending, isError, refetch, isRefetching } = useMyClubs();
  // R3E-1: a founder becomes a member only on approval, so a club waiting for review shows here too
  const { data: requests } = useMyClubRequests();
  const waiting = (requests ?? []).filter((club) => club.status === "PENDING_APPROVAL");
  const tooltip = useTooltipOnDemand(!!clubs?.length);
  return (
    <section aria-label="My clubs">
      <SectionHead title="My clubs" more={{ to: "/clubs", label: "All clubs" }} />
      {/* 55-5 (#1896): as tall as the row of tiles it turns into (a 56 px picture, two lines of name, the paddings) */}
      {isPending ? <Loading label="Loading your clubs…"><Skeleton className="h-[7.75rem]" /></Loading> : isError && !clubs ? (
        <ErrorState compact polite what="your clubs" onRetry={refetch} retrying={isRefetching} />
      ) : !clubs?.length && waiting.length === 0 ? (
        <div className="flex items-center gap-4 rounded-xl border border-dashed p-4">
          <Duck pose="clipboard" size={60} />
          <div>
            <p className="font-semibold">No clubs yet</p>
            <Link to="/clubs" className="inline-flex items-center gap-1 text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11">
              Find your first club <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
            <p className="text-sm text-muted-foreground">
              Or <Link to="/clubs/new" className="text-link underline underline-offset-4">start a club</Link> of your own.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* VS-13 (#1111): 4 px above and below inside the scroll, so a tile's focus ring isn't cut (-mt-1 keeps the place) */}
          <ul className="-mx-4 -mt-1 flex gap-3 overflow-x-auto px-4 pt-1 pb-1 lg:mx-0 lg:flex-wrap lg:px-0">
            {waiting.map((club) => <WaitingTile key={club.id} name={club.name ?? "Club"} slug={club.slug ?? ""} avatarUrl={club.avatarUrl} />)}
            {clubs?.map((club) => <ClubTile key={club.clubId} club={club} tooltip={tooltip} />)}
          </ul>
          {/* HO-4 (first-run.md): only archived clubs count as none for the first-run help, and say so */}
          {!!clubs?.length && waiting.length === 0 && clubs.every((club) => club.status === "ARCHIVED") && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              <p className="text-muted-foreground">All your clubs are archived. Find an active club, or ask to revive one of yours.</p>
              <Link to="/clubs" className={buttonVariants({ variant: "outline", size: "sm" })}>Browse clubs</Link>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * #1855: the tooltip's code (PT-7) on demand, once the browser is idle after Home has drawn, so it isn't part of Home's
 * first load (the Next app's 264 KB budget); until then a tile is the plain link, as it was.
 */
function useTooltipOnDemand(wanted: boolean): typeof TooltipModule | null {
  const [module, setModule] = useState<typeof TooltipModule | null>(null);
  useEffect(() => {
    if (!wanted || module) return;
    let cancelled = false;
    const load = () => { void import("@/shared/ui/tooltip").then((m) => { if (!cancelled) setModule(m); }).catch(() => undefined); };
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(load, { timeout: 3000 }) : window.setTimeout(load, 1500);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); else window.clearTimeout(idle);
    };
  }, [wanted, module]);
  return module;
}

function ClubTile({ club, tooltip }: { club: MyClub; tooltip: typeof TooltipModule | null }) {
  const archived = club.status === "ARCHIVED";
  // an archived club gets no new messages: no unread to ask for
  const { data: chat } = useChatUnread(archived ? "" : club.clubId ?? "");
  const { data: forum } = useForumUnread(archived ? "" : club.clubId ?? "");
  const unread = [...(chat ?? []), ...(forum ?? [])].reduce((sum, c) => sum + (c.unread ?? 0), 0);
  const name = club.name ?? "Club";
  // 55-1 (#1855 review): the tooltip's code arriving swaps the link for its trigger, a new node, so a tile with keyboard
  // focus then would drop focus to the page; that tile stays the plain link until focus leaves it
  const box = useRef<HTMLLIElement>(null);
  const [withTooltip, setWithTooltip] = useState(false);
  useEffect(() => {
    if (!tooltip || withTooltip || box.current?.contains(document.activeElement)) return;
    setWithTooltip(true);
  }, [tooltip, withTooltip]);
  const link = (
    <Link to={`/c/${club.slug}`} className="group relative flex flex-col items-center gap-1.5 rounded-lg p-1 text-center outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          aria-label={archived ? `${name}, archived` : unread > 0 ? `${name}, ${unread} unread` : name} />
  );
  const inside = (
    <>
      <span className={cn("[&>[data-slot=avatar]]:size-14", archived && "opacity-60 grayscale")}><ClubAvatar name={name} url={club.avatarUrl} size="lg" shape="square" decorativeInitials /></span>{/* 16-1 */}
      {/* data-clamp-tooltip: the layout gate's LY-9 lets this clamp be, since the whole name is in the link and its tooltip */}
      <span data-clamp-tooltip="" className="line-clamp-2 text-[0.8125rem] leading-4 font-semibold group-hover:underline large-text:line-clamp-3">{name}</span>
      {archived && <span aria-hidden="true" className="font-mono text-xs leading-3 text-muted-foreground lowercase">Archived</span>}
      <CountBadge count={unread} className="absolute top-0 right-1" />
    </>
  );
  return (
    <li ref={box} className="w-20 shrink-0" onBlur={() => { if (tooltip && !withTooltip) setWithTooltip(true); }}>
      {/* #1855 (LY-9 vs PT-8, design call b): a long name keeps two lines (three at large text) under the picture; the
          whole name is in the link's name and, on hover or keyboard focus, in a tooltip (PT-7) */}
      {tooltip && withTooltip ? (
        <tooltip.Tooltip>
          <tooltip.TooltipTrigger render={link}>{inside}</tooltip.TooltipTrigger>
          <tooltip.TooltipContent><bdi translate="no">{name}</bdi></tooltip.TooltipContent>
        </tooltip.Tooltip>
      ) : <Link {...link.props}>{inside}</Link>}
    </li>
  );
}

/** A club I asked for, not approved yet: opens its page, which says what happens next. */
function WaitingTile({ name, slug, avatarUrl }: { name: string; slug: string; avatarUrl?: string | null }) {
  return (
    <li className="w-20 shrink-0">
      <Link to={`/c/${slug}`} className="group flex flex-col items-center gap-1.5 rounded-lg p-1 text-center outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            aria-label={`${isolate(name)}, waiting for review`}>
        <span /* opacity-ok: a club picture, not text */ className="opacity-60 [&>[data-slot=avatar]]:size-14"><ClubAvatar name={name} url={avatarUrl} size="lg" shape="square" decorativeInitials /></span>
        <span className="line-clamp-2 text-[0.8125rem] leading-4 font-semibold group-hover:underline">{name}</span>
        <span className="text-xs leading-3 text-muted-foreground">Waiting for review</span>
      </Link>
    </li>
  );
}

type CalendarItem = NonNullable<ReturnType<typeof useCampusCalendar>["data"]>[number];

function NextUp({ events, pending, failed, onRetry }: { events: CalendarItem[]; pending: boolean; failed: boolean; onRetry: () => unknown }) {
  return (
    <section aria-label="Next up">
      <SectionHead title="Next up" more={{ to: "/calendar", label: "Calendar" }} />
      {/* 55-5 (#1896): as tall as NothingSoon, the usual answer (a line, then its link's row, 44 px on touch) */}
      {pending ? <Loading label="Loading your events…"><Skeleton className="h-[2.75rem] pointer-coarse:h-[4.25rem]" /></Loading> : failed ? <ErrorState compact polite what="your events" onRetry={onRetry} /> : events.length === 0 ? (
        <NothingSoon after={new Date(Date.now() + 14 * DAY).toISOString()} />
      ) : (
        <ul className="flex flex-col gap-3">
          {events.map((event) => {
            const start = new Date(event.start!);
            return (
              <li key={event.id}>
                <Link to={`/events/${event.id}`} aria-label={nextUpLabel(event)} className="group flex items-center gap-3 rounded-lg outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                  <span className="grid w-12 shrink-0 justify-items-center rounded-md bg-duck py-1 text-on-duck">
                    <span className="font-mono text-xs leading-3 lowercase">{formatWeekday(start)}</span>
                    <span className="font-display text-2xl leading-6">{formatDayOfMonth(start)}</span>
                  </span>
                  <span className="min-w-0">
                    <span className="line-clamp-2 break-words font-semibold group-hover:underline">{event.title}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {event.clubName} · {timeOf(event.start!)}{placeOf(event) ? ` · ${placeOf(event)}` : ""}{event.going ? ` · ${event.going} going` : ""}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const timeOf = (iso: string) => formatTime(iso);

/** R7F-12, AX-8: "Today, 18:00, Robot Night, Robot Lab, 3 going" ("Tomorrow, …", else "Sun 20 Dec, …"): no date sums by ear. */
export function nextUpLabel(event: { start?: string; title?: string; clubName?: string; going?: number }, now = new Date()): string {
  const start = event.start!;
  const day = formatDayLabel(start, now) === "Today" ? "Today"
    : formatDayLabel(start, new Date(now.getTime() + 86_400_000)) === "Today" ? "Tomorrow" : formatDayLabel(start, now);
  return `${day}, ${timeOf(start)}, ${event.title}${event.clubName ? `, ${event.clubName}` : ""}${event.going ? `, ${event.going} going` : ""}`;   // rtl-ok: nextUpLabel, an accessible name
}



/**
 * QS-2 (#1181): Next up with nothing in two weeks says what comes after: "Nothing in the next two weeks. Next: Robot
 * night, Mon 14 Sep." With nothing in your clubs, the campus's events; with nothing anywhere, Browse clubs.
 */
function NothingSoon({ after }: { after: string }) {
  const mine = useNextEvents({ scope: "mine" }, { after: after.slice(0, 13) + ":00:00Z", limit: 1 });
  const all = useNextEvents({ scope: "all" }, { limit: 1, enabled: mine.isSuccess && mine.data.length === 0 });
  const next = mine.data?.[0];
  const elsewhere = (all.data?.length ?? 0) > 0;
  const link = "inline-flex items-center text-sm font-semibold text-link hover:underline pointer-coarse:min-h-11";   // RG-1 (#1852)
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">
        Nothing in the next two weeks.
        {next?.start && <> Next: <Link to={`/events/${next.id}`} className="font-semibold text-foreground hover:underline">{next.title}</Link>, {formatDate(next.start)}.</>}
      </p>
      {/* 55-5 (#1896): the link's row is kept while its two answers come, so nothing under it moves when it appears */}
      <div className="min-h-5 pointer-coarse:min-h-11">
        {next || elsewhere
          ? <Link to="/calendar" className={link}>See campus events</Link>
          : mine.isSuccess && all.isSuccess && <Link to="/clubs" className={link}>Browse clubs</Link>}
      </div>
    </div>
  );
}
