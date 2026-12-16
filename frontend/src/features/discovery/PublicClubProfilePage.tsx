import { HistoryIcon, UsersIcon } from "lucide-react";
import { Link, useParams, Navigate, useSearchParams } from "@/shared/navigation";
import { rememberReturnTo, useMe } from "@/features/auth";
import { Button } from "@/shared/ui/button";
import { useCancelJoinRequest, useMyMembership } from "@/features/membership";
import { toast } from "sonner";
import { toastError } from "@/shared/ui/toastError";
import { ApiError } from "@/shared/api/errors";
import { formatDate } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Markdown } from "@/shared/ui/Markdown";
import { type ClubStatus, StatusBadge } from "@/shared/ui/StatusBadge";
import { type PublicClub, usePublicClub } from "./api";
import { CLUB_NOT_FOUND_TITLE, ClubNotFoundPage } from "./ClubNotFoundPage";
import { rememberJoinIntent } from "@/shared/lib/joinIntent";
import { safeReturnTo } from "@/shared/lib/safeReturnTo";
import { isolate } from "@/shared/lib/bidi";

/** /clubs/:slug/about, public (R-24): what a visitor may know about a club, and the way in. */
export function PublicClubProfilePage() {
  const { slug = "" } = useParams();
  const { data: club, error, isPending } = usePublicClub(slug);
  const missing = error instanceof ApiError && error.status === 404;
  usePageTitle(missing ? CLUB_NOT_FOUND_TITLE : club?.name);

  if (isPending) return <FullPageSpinner />;
  if (error) {
    if (missing) return <ClubNotFoundPage />;
    throw error;
  }

  if (club.slug && club.slug !== slug) return <Navigate to={`/clubs/${club.slug}/about`} replace />;     // an old address (E04-S05)

  const members = club.memberCount ?? 0;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="overflow-hidden rounded-xl border bg-card">
        {club.bannerUrl
          ? <img src={club.bannerUrl} alt="" className="h-32 w-full object-cover sm:h-44" />
          : <div className="h-32 bg-linear-to-r from-primary/25 via-primary/10 to-muted sm:h-44" aria-hidden="true" />}
        {/* A club's name is never cut (PT-8): stacked on phones, a row from 640 px where the name wraps first */}
        <div className="flex flex-col gap-3 px-4 pb-4 sm:flex-row sm:items-end sm:gap-4 sm:px-6">
          <div className="-mt-5 self-start rounded-[26%] bg-card p-1">
            <ClubAvatar name={club.name ?? ""} url={club.avatarUrl} size="lg" shape="square" />
          </div>
          <div className="min-w-0 space-y-1 sm:flex-1 sm:pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{club.name}</h1>
              {club.status === "ARCHIVED" && <StatusBadge status={club.status as ClubStatus} />}
            </div>
            {club.tagline && <p dir="auto" className="text-muted-foreground">{club.tagline}</p>}
          </div>
          <div className="flex flex-col gap-2 *:w-full sm:shrink-0 sm:flex-row sm:*:w-auto">
            <JoinCta club={club} />
          </div>
        </div>
      </header>
      {/* P1541-1: under the header, so a screen reader arriving on the h1 reads it next */}
      <MemberLinkNotice club={club} />

      <Card>
        <CardHeader>
          {/* The page's outline: the club's name (h1), About (h2), then the description's own headings under it */}
          <CardTitle role="heading" aria-level={2}>About</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5"><UsersIcon className="size-4" aria-hidden="true" />{members} {members === 1 ? "member" : "members"}</span>
            <span>{club.category}</span>
            {club.foundedAt && <span>Founded {formatDate(club.foundedAt)}</span>}
            {(club.currentEra ?? 1) > 1 && <span>Era {club.currentEra}</span>}
          </p>
          {club.description
            ? <Markdown headingsBelow={2}>{club.description}</Markdown>
            : <p className="text-sm text-muted-foreground">No description yet.</p>}
          {!!club.tags?.length && (
            <ul className="flex flex-wrap gap-2" aria-label="Tags">
              {club.tags.map((tag) => (
                <li key={tag}>
                  <Link to={`/clubs?tag=${encodeURIComponent(tag)}`} className="rounded-full border px-2.5 py-0.5 text-sm hover:border-primary/50 hover:bg-accent/40">
                    #{tag}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * The way in (08-frontend §9.1). Joining happens on the club page, whose join button runs ?intent=join (E07-S02);
 * visitors log in first and come back to it through returnTo.
 */
function JoinCta({ club }: { club: PublicClub }) {
  const { data: me, isPending: meLoading } = useMe();
  const { data: membership } = useMyMembership(club.clubId ?? "", !!me);
  const clubPage = `/c/${club.slug}`;
  // #1680 (U-295 A): "Ask to join", as the wizard and Approvals; CD-1 (#1517): logged out, it says Log in first
  const joinLabel = club.joinPolicy === "OPEN" ? "Join club" : "Ask to join";

  if (club.status === "ARCHIVED") {
    return (
      <Link to={`${clubPage}/history`} className={buttonVariants({ variant: "outline" })}>
        <HistoryIcon /> See its history
      </Link>
    );
  }
  // Nothing until we know who is looking: a member must not see "Join" flash before "Open club page".
  if (meLoading || (me && !membership)) return null;
  if (!me) {
    return <Link to={`/login?returnTo=${encodeURIComponent(`${clubPage}?intent=join`)}`} className={buttonVariants()}
                 onClick={() => rememberJoinIntent(clubPage)}>{club.joinPolicy === "OPEN" ? "Log in to join" : "Log in to ask to join"}</Link>;
  }
  if (membership?.member) {
    return <Link to={clubPage} className={buttonVariants()}>Open club page</Link>;
  }
  return (
    <>
      {membership?.pendingRequest
        // R7F-24: text, not a disabled button Tab can't reach; #1541: and Cancel request here too, not a dead end
        ? <CancelRequest clubId={club.clubId ?? ""} />
        : <Link to={`${clubPage}?intent=join`} className={buttonVariants()} onClick={() => rememberJoinIntent(clubPage)}>{joinLabel}</Link>}
      <Link to={clubPage} className={buttonVariants({ variant: "outline" })}>Open club page</Link>
    </>
  );
}

/**
 * A members' address this page stands in for (UXW-68): only this club's own pages (an old address was turned into the
 * one it has now on the way here), tested on the normalised value, so "/c/x/../../settings" or another club's page
 * never rides on it.
 */
function openedClubPage(value: string | null, own: string): string | null {
  if (!value) return null;
  const safe = safeReturnTo(value);
  const slug = /^\/c\/([^/?#]+)(?:[/?#]|$)/.exec(safe)?.[1];
  if (!slug) return null;
  let asked: string;
  try { asked = decodeURIComponent(slug); } catch { return null; }
  return own && asked === own ? safe : null;
}

/**
 * UXW-68 (#1541): someone opened a member's link to this club logged out and got its public page instead. Log in with
 * 42 takes them back to the address they opened, with its #place.
 */
function MemberLinkNotice({ club }: { club: PublicClub }) {
  const { data: me, isPending } = useMe();
  const [params] = useSearchParams();
  const opened = openedClubPage(params.get("returnTo"), club.slug ?? "");
  if (!opened || isPending || me) return null;
  const logIn = () => {
    // a server redirect carries the #place over to this page's address; the SPA put it in returnTo already
    rememberReturnTo(opened.includes("#") ? opened : opened + window.location.hash);
    window.location.assign("/oauth2/authorization/fortytwo");      // full-page navigation, as Log in's own button
  };
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm">Log in to see {isolate(club.name ?? "")}'s events and channels.</p>
      <Button onClick={logIn} className="max-sm:w-full">Log in with 42</Button>
    </div>
  );
}

/** #1541 (app-gaps.md): a request waiting, said as text, with the way to take it back. */
function CancelRequest({ clubId }: { clubId: string }) {
  const cancel = useCancelJoinRequest(clubId);
  return (
    <>
      <p className="self-center text-sm text-muted-foreground">Request sent.</p>
      <Button variant="outline" busy={cancel.isPending} onClick={() => {
        if (cancel.isPending) return;
        cancel.mutate(undefined, {
          onSuccess: () => toast.success("Request cancelled."),
          onError: (error) => toastError(error, "cancel the request"),
        });
      }}>Cancel request</Button>
    </>
  );
}
