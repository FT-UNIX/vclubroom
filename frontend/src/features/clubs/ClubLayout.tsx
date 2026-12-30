import { ChevronLeftIcon, SettingsIcon } from "lucide-react";
import { lazy, Suspense } from "react";
import { CLUB_NOT_FOUND_TITLE, ClubNotFoundPage } from "@/features/discovery";
import { Link, Navigate, Outlet, useLocation, useParams } from "@/shared/navigation";
import { FILL, useInChatLayout } from "@/shared/chat";
import { useMe } from "@/features/auth";
import { JoinButton, type MembershipView, useMemberSummary, useMyMembership } from "@/features/membership";
import { SpaceSidebar } from "@/features/spaces";
import { ApiError } from "@/shared/api/errors";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { useShortScreen } from "@/shared/lib/visualViewport";
import { cn } from "@/shared/lib/utils";
import { CURRENT_TAB } from "@/shared/ui/currentMark";
import { buttonVariants } from "@/shared/ui/button";
import { CustomEmojiProvider } from "@/features/emoji";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { type ClubStatus, StatusBadge } from "@/shared/ui/StatusBadge";
import { type Club, useClub } from "./api";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { ArchivedNotice } from "./ArchivedNotice";

// #1393 (CM2-11): the owners' Restore and its confirm; most clubs are active, so they load only for an archived one,
// off the club page's first load (the Next size budget), inside the notice drawn with the page (P648-1)
const ArchivedActions = lazy(() => import("./ArchivedBanner").then((m) => ({ default: m.ArchivedActions })));
import { useSettingsStatus, visibleSettingsTabs } from "./settingsTabs";
import { settingsTitle } from "./settingsTabs";
import { NoChannels } from "./NoChannels";
import { isolate } from "@/shared/lib/bidi";

type Viewer = { membership: MembershipView | undefined; admin: boolean };

/**
 * The five club tabs (E34-S04, U-08). `match` lists the paths that belong to a tab: Members and History live inside
 * About, a channel inside Channels. Settings is the gear in the header, for those who manage something.
 */
const TABS: { path: string; label: string; match: string[]; visible?: (viewer: Viewer) => boolean }[] = [
  { path: "", label: "Home", match: [] },
  { path: "channels", label: "Channels", match: ["channels", "s/"] },
  { path: "events", label: "Events", match: ["events"] },
  { path: "goals", label: "Goals", match: ["goals"], visible: ({ membership, admin }) => !!membership?.member || admin },   // E36
  { path: "about", label: "About", match: ["about", "members", "history"] },
];

/**
 * Frame of every /c/:slug page (08-frontend §9.2, E34-S04): header, the five club tabs, then the page, with the
 * channel list on its left on laptops. Loads the club once; pages read it with useCurrentClub().
 */
export function ClubLayout() {
  const { slug = "" } = useParams();
  const { data: club, error, isPending } = useClub(slug);
  const { data: me } = useMe();
  const membershipQuery = useMyMembership(club?.id ?? "", !!club?.id);
  const membership = membershipQuery.data;
  // #1876 (CL-1): a pending club's founder isn't a member until approval (membership/me says owner false); its
  // founderId says it's theirs, for its profile and the review notice's Edit your request. FS-1: and for the moment
  // after approval, before membership/me has caught up (the gear doesn't blink away)
  const { status: tabsStatus, founder } = useSettingsStatus(club ?? {}, membershipQuery);
  const { pathname, search } = useLocation();
  // E58-S01: a chat channel takes the height left under the club's header; only its messages scroll
  const chat = useInChatLayout();
  const rest = pathname.slice(`/c/${slug}/`.length);
  // round 11: a settings page names itself too, "Invite links · Robot Lab · Clubroom"
  const current = TABS.find(({ match }) => match.some((m) => rest.startsWith(m)))?.label
    ?? (rest.startsWith("settings") ? settingsTitle(rest) : "Home");
  const inChannel = rest.startsWith("s/");
  // TL-07 (#1089): a chat on a short screen gets the phone's layout at every width: the back link, not the club's
  // header and tabs, so the messages and the composer keep the height
  const short = useShortScreen();
  const shortChat = inChannel && chat && short;
  const missing = error instanceof ApiError && error.status === 404;
  // a fallback: a channel names itself more precisely ("#random · Chess Club")
  usePageTitle(missing ? CLUB_NOT_FOUND_TITLE : current === "Home" ? null : current, missing ? null : club?.name, { fallback: !missing });

  if (isPending) return <FullPageSpinner />;
  if (error) {
    if (error instanceof ApiError && error.status === 404) {
      // AP-1 (privacy, H4), UXW-69: the one page, the same whether it doesn't exist, waits for approval or is hidden
      return <ClubNotFoundPage />;
    }
    throw error;                                   // the route's error page takes over
  }

  // An old address (E04-S05): go to the current one, keeping the rest of the path.
  if (club.slug && club.slug !== slug) {
    return <Navigate to={pathname.replace(`/c/${slug}`, `/c/${club.slug}`) + search} replace />;
  }

  const open = club.status === "ACTIVE" || club.status === "ARCHIVED";
  const viewer = { membership, admin: !!me?.admin };
  // OC-1 (#1475): the founder of a club waiting for approval edits its profile too
  const canManage = (club.status === "ACTIVE" || club.status === "PENDING_APPROVAL") && visibleSettingsTabs(membership, tabsStatus, founder).length > 0;
  const showRail = open && (current !== "Channels" || inChannel);
  return (
    // E58-S05 (design review): in a chat channel the club's chrome tightens, so the thread gets the height
    // NS-1 (#1728): data-chat-* let theme.css lay a chat out like this before React knows it's one
    <div data-chat-fill="gap" className={cn(chat ? cn(FILL, "gap-2") : "space-y-4")}>
      {/* Phones: a channel is a screen of its own, with a way back to the list. */}
      {/* PW-69 (#1074): a chat channel carries its back link in its own header row (ChannelPage), one bar, not two */}
      {inChannel && !chat && (
        <Link to={`/c/${slug}/channels`} data-chat-hide="" className={cn("-mt-4 flex min-h-11 items-center gap-1 text-sm font-semibold text-muted-foreground", !shortChat && "md:hidden")}>
          <ChevronLeftIcon aria-hidden="true" className="size-4" />{isolate(club.name)} · Channels
        </Link>
      )}
      {/* CM2-7 (#1206): where a channel hides the club's banner (phones, and short screens), it says why it's read-only */}
      {inChannel && club.status === "ARCHIVED" && (
        // F371-2: static, so a plain note (role=status would be read on some channel opens and never on others)
        <p className={cn("-mt-2 rounded-lg border bg-muted/50 px-3 py-2 text-sm", !shortChat && "md:hidden")}>
          <span className="font-medium">This club is archived.</span> Everything stays readable, but nothing new can be posted.
        </p>
      )}
      {/* #1855 (LY-9, design call): where a channel hides the club's header (a phone, or a short screen), the club's name
          stays the page's h1 for screen readers; the channel's own name is its h2 */}
      {inChannel && <h1 translate="no" className={cn("sr-only", !shortChat && "md:hidden")}>{club.name}</h1>}
      <div className={cn(chat ? "space-y-2" : "space-y-4", inChannel && "hidden", inChannel && !shortChat && "md:block")}>
        <ClubHeader club={club} canManage={canManage} compact={chat} />
        {!open && <ReviewNotice club={club} editable={club.status === "PENDING_APPROVAL" && (!!membership?.owner || founder)} />}
        {club.status === "ARCHIVED" && (
          // the notice is there at once; its actions that don't load say so in a toast (DeferredBoundary), it stays
          <ArchivedNotice club={club}>
            <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={null}><ArchivedActions club={club} /></Suspense></DeferredBoundary>
          </ArchivedNotice>
        )}
        {open && (
          <nav aria-label="Club" className="-mx-4 overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
            <ul className="flex gap-1">
              {TABS.filter(({ visible }) => !visible || visible(viewer)).map(({ path, label }) => (
                <li key={label}>
                  <Link to={path ? `/c/${slug}/${path}` : `/c/${slug}`} aria-current={current === label ? "page" : undefined}
                        className={cn(
                          chat ? "min-h-10 pointer-coarse:min-h-11" : "min-h-11", "relative flex items-center px-3 text-sm font-semibold outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
                          current === label ? CURRENT_TAB : "text-muted-foreground hover:text-foreground",   // MK-1: stays in forced colours
                        )}>
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
      {/* Laptops: the channel list stays on the left (U-08), except on the Channels tab, which is that list. */}
      <div data-chat-grid="" className={cn("grid gap-6", showRail && "md:grid-cols-[13rem_minmax(0,1fr)]", chat && "min-h-0 flex-1 grid-rows-[minmax(0,1fr)]")}>
        {showRail && (
          <aside aria-label="Channels" className={cn("hidden min-w-0 md:block", chat && "overflow-y-auto")}>
            <SpaceSidebar clubId={club.id ?? ""} clubSlug={slug} empty={<NoChannels club={club} compact />} />
          </aside>
        )}
        <section data-chat-fill="" className={cn("min-w-0", chat && FILL)}>
          {/* E39-S02: the club's own emoji in everything below, for its members */}
          <CustomEmojiProvider clubId={club.id ?? ""} label={club.name ?? "This club"} iconUrl={club.avatarUrl}
                               enabled={!!membership?.member || !!me?.admin}>
            <Outlet context={club} />
          </CustomEmojiProvider>
        </section>
      </div>
    </div>
  );
}

function ClubHeader({ club, canManage, compact }: { club: Club; canManage: boolean; compact: boolean }) {
  const actions = (
    <>
      {canManage && (
        <Link to={`/c/${club.slug}/settings`} aria-label="Club settings" title="Club settings" className={buttonVariants({ variant: "outline", size: "icon" })}>
          <SettingsIcon aria-hidden="true" />
        </Link>
      )}
      <JoinButton club={{ id: club.id ?? "", name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />
    </>
  );
  if (compact) {
    // E58-S05 (design review): while a chat channel is open, a 64 px header instead of the banner, so the chat gets the
    // height; the banner, the big title and the tagline come back on the club's other tabs.
    return (
      // LT-9 (PT-8b, #1722): at large text the title goes under the logo, whole, never clamped
      <header className="flex min-h-14 items-center gap-3 rounded-xl border bg-card px-4 py-1.5 max-lg:large-text:flex-wrap">
        <span className="contents max-lg:large-text:hidden"><ClubAvatar name={club.name ?? ""} url={club.avatarUrl} shape="square" /></span>
        <div className="flex min-w-0 flex-1 items-baseline gap-3 max-lg:large-text:order-last max-lg:large-text:basis-full max-lg:large-text:flex-wrap">
          {/* CL-3: a long name gets two lines before it's cut (at large text, all of them) */}
          <h1 data-club-title translate="no" tabIndex={-1} title={club.name} className="line-clamp-2 text-lg leading-snug font-semibold break-words outline-hidden max-lg:large-text:line-clamp-3 lg:large-text:line-clamp-none">{club.name}</h1>
          {club.status !== "ACTIVE" && <StatusBadge status={club.status as ClubStatus} />}
          <MemberLine club={club} />
        </div>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </header>
    );
  }
  return (
    <header className="overflow-hidden rounded-xl border bg-card">
      {club.bannerUrl
        ? <img src={club.bannerUrl} alt="" className="h-32 w-full object-cover sm:h-44" />
        : (
          // No banner: the club's own colour with a pixel dither, never a blank grey box. In dark, the card colour with the
          // dither at 6%: the skeletons' stronger --dither read as a missing image there (S05 design review)
          <div aria-hidden="true" className="h-24 bg-primary/25 [background-image:repeating-conic-gradient(var(--dither)_0_25%,transparent_0_50%)] [background-size:8px_8px] sm:h-36 dark:bg-card dark:[background-image:repeating-conic-gradient(color-mix(in_oklch,var(--foreground)_6%,transparent)_0_25%,transparent_0_50%)]" />
        )}
      <div className="flex flex-wrap items-end gap-4 px-4 pb-4 sm:px-6">
        <div className="-mt-5 self-start rounded-[26%] bg-card p-1">
          <ClubAvatar name={club.name ?? ""} url={club.avatarUrl} size="lg" shape="square" />
        </div>
        {/* LT-9 (PT-8b): at large text the title takes the full width, under the logo */}
        <div className="min-w-0 flex-1 space-y-1 pt-3 max-lg:large-text:basis-full">
          <div className="flex flex-wrap items-center gap-2">
            <h1 data-club-title translate="no" tabIndex={-1} className="font-display text-[2.125rem] leading-none font-normal break-words outline-hidden sm:text-[2.75rem]">{club.name}</h1>
            {/* Members don't need to read "Active": only a club that isn't open says so. */}
            {club.status !== "ACTIVE" && <StatusBadge status={club.status as ClubStatus} />}
          </div>
          {club.tagline && <p dir="auto" className="text-muted-foreground">{club.tagline}</p>}
          <MemberLine club={club} />
        </div>
        {/* Its own row on phones, so the club's name keeps the width it needs. */}
        {/* VS-5 (#1758): at large text its buttons wrap, never cut by the header */}
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">{actions}</div>
      </div>
    </header>
  );
}

/** "42 members · 6 online": opens the member list. */
function MemberLine({ club }: { club: Club }) {
  const { data: summary } = useMemberSummary(club.id ?? "");
  if (!summary) return null;
  const n = summary.memberCount ?? 0;
  return (
    <Link to={`/c/${club.slug}/members`} className="font-mono text-xs text-muted-foreground hover:underline">
      {n} {n === 1 ? "member" : "members"}
    </Link>
  );
}

/** A club that is not open yet: only its founder and the admins can see this page. */
function ReviewNotice({ club, editable = false }: { club: Club; editable?: boolean }) {
  const rejected = club.status === "REJECTED";
  return (
    <div role="status" className={cn("rounded-xl border p-4 text-sm", rejected ? "border-destructive/40 bg-destructive/5" : "bg-muted/50")}>
      <p className="font-medium">{rejected ? "This request was rejected" : "Waiting for approval"}</p>
      <p className="text-muted-foreground">
        {rejected
          ? club.reviewNote ?? "No reason was given."
          : "An admin will review this request. Until then only you and the admins can see this page."}
      </p>
      {/* OC-1 (#1475, MD-5): its picture and description can change while it waits */}
      {editable && <Link to={`/c/${club.slug}/settings/profile`} className="mt-1 inline-flex min-h-11 items-center text-link underline underline-offset-4">Edit your request</Link>}
    </div>
  );
}
