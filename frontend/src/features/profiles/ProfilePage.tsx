import { BanIcon, CrownIcon, FlagIcon, ImageIcon, MoreHorizontalIcon, UserRoundXIcon } from "lucide-react";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { MessageButton } from "@/features/conversations";
import { FollowButton, FollowCounts, FriendButton } from "@/features/friends";
import { ReportDialog } from "@/features/reports";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { ApiError } from "@/shared/api/errors";
import { formatDate } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { CustomStatus, PresenceDot, usePresence } from "@/features/presence";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { accentOf } from "./accents";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { LinkedText } from "@/shared/ui/LinkedText";
import { Skeleton } from "@/shared/ui/skeleton";
import { BadgeList } from "@/features/goals";
import { useBlock, useBlockedIds, usePinnedPost, useProfile, useProfileLook } from "./api";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { ProfileLinks } from "./ProfileLinks";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { profileTitle } from "./profileTitle";
import { BackTo } from "@/shared/ui/BackLink";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { blockConsequence } from "./blockWords";
import { isolate } from "@/shared/lib/bidi";
import { ErrorState } from "@/shared/ui/ErrorState";

/**
 * /u/:login (E24-S01): someone's profile. Their clubs are the ones I'm in too, plus the ones they own: a club's
 * member list is for its members, so a profile never tells me more.
 */
/** R7F-21: the tab and the screen reader say whose profile: "Rui Costa (@rui) · Clubroom". Only once it's loaded. */
function ProfileTitle({ name, login }: { name?: string; login: string }) {
  usePageTitle(profileTitle(name, login));                           // F388-6: web/ uses the same
  return null;
}

export function ProfilePage() {
  const { login = "" } = useParams();
  const profileQuery = useProfile(login);
  const { data: profile, isPending, error } = profileQuery;
  const { data: me } = useMe();
  const blocked = useBlockedIds();
  const block = useBlock();
  const [confirming, setConfirming] = useState(false);
  const [reporting, setReporting] = useState<"USER" | "PROFILE_PICTURE" | null>(null);   // E42-S02: from the "…" menu

  const { data: presenceMap } = usePresence([profile?.person?.id]);       // E32-S06
  const { data: look } = useProfileLook(profile?.person?.id);              // E32-S09
  const { data: pinned } = usePinnedPost(profile?.person?.id);
  // GP2-4 (#1810): Block swaps the actions for "You blocked …" with Unblock, and Unblock swaps them back: focus goes to
  // what took the pressed control's place, never to the page
  const actionsRef = useRef<HTMLDivElement>(null);
  const unblockRef = useRef<HTMLButtonElement>(null);
  const blockedNow = !!profile?.person?.id && blocked.has(profile.person.id);   // before the early returns (hooks)
  const wasBlocked = useRef(blockedNow);
  useEffect(() => {
    if (wasBlocked.current === blockedNow) return;
    wasBlocked.current = blockedNow;
    const id = window.setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      (blockedNow ? unblockRef.current : actionsRef.current?.querySelector<HTMLElement>("button:not([disabled]), a[href]"))?.focus();   // a loading Follow is disabled
    }, 0);
    return () => window.clearTimeout(id);
  }, [blockedNow]);

  if (isPending) return <Skeleton className="h-48" />;
  // PF-1 (NX-3): unknown, deleted, merged away or not mine to see all read the same, never confirming a login exists
  if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
    return <NotFoundState pageTitle={PAGE_TITLES.profileUnavailable} icon={UserRoundXIcon} title="This profile isn't available."
                          action={<Link to="/people" className="text-link text-sm underline underline-offset-4">← People</Link>} />;
  }
  // EO-24, IV2-2: a failure that isn't a 404 says so with Try again, never "not found"
  const failed = failedLoad(profileQuery, "this profile");
  if (failed) return failed;
  // PF-2: an answer without the person is a failure like any other, with a real Try again
  if (!profile?.person) return <ErrorState what="this profile" onRetry={() => void profileQuery.refetch()} retrying={profileQuery.isRefetching} />;
  const person = profile.person;
  if (person.login && person.login.toLowerCase() !== login.toLowerCase()) {
    return <Navigate to={`/u/${person.login}`} replace />;                // E37-S04: a merged account's old link
  }
  const name = person.displayName ?? person.login ?? "";
  const isMe = !!me?.id && me.id === person.id;
  const isBlocked = !!person.id && blocked.has(person.id);
  // PP-2 (U-152 A): when they blocked me, the server says canConnect: false, and the profile shows as usual without
  // Follow, Friend and Message (not even the Message button's "can't get messages" line), never saying why. My own
  // blocks are PS-B's reduced page (`shown` below)
  const connect = !isBlocked && profile.canConnect !== false;
  const presence = presenceMap?.get(person.id ?? "");
  // PR-a (PS-B, #1713): someone I blocked shows name, picture and @login, then "You blocked …" with Unblock; nothing else
  const shown = person.active && !isBlocked;
  const unblock = () => { if (!block.isPending) block.mutate({ userId: person.id ?? "", block: false }, {
    onSuccess: () => toast.success(`${isolate(name)} can reach you again.`), onError: (e) => toastError(e, "unblock them"),
  }); };

  return (
    <div className="max-w-2xl space-y-8">
      <ProfileTitle name={person.displayName} login={person.login ?? login} />
      <BackTo to="/people" label="People" className="-mb-6" />
      {shown && (
        <div aria-hidden="true" className={cn("h-28 overflow-hidden rounded-xl sm:h-36", !look?.accent && !look?.bannerUrl && "border bg-card")}
             style={look?.accent ? { backgroundColor: accentOf(look.accent).fill } : undefined}>
          {/* No banner: a quiet pixel dither, never a flat block. Without a chosen accent it's the club banners' (the
              card with the dither at 6% of the foreground, both themes); with one, the accent under a 6% white dither. */}
          {look?.bannerUrl ? <img src={look.bannerUrl} alt="" className="size-full object-cover" />
            : <div className={cn("size-full [background-size:8px_8px]", look?.accent
                ? "[background-image:repeating-conic-gradient(rgb(255_255_255/0.06)_0_25%,transparent_0_50%)]"
                : "[background-image:repeating-conic-gradient(color-mix(in_oklch,var(--foreground)_6%,transparent)_0_25%,transparent_0_50%)]")} />}
        </div>
      )}
      <header className="flex flex-wrap items-center gap-4">
        <div className={cn(shown && "-mt-14 w-full")}><span className="relative inline-block rounded-full bg-background p-1">
          <ClubAvatar name={name} url={person.avatarUrl} size="lg" />
          {shown && <PresenceDot presence={presence} className="absolute right-0 bottom-0 size-3.5" />}
        </span></div>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-extrabold break-words">{name}<AccountLabel label={person.label} className="ml-2" /></h1>
          {shown && <CustomStatus presence={presence} className="block" />}
          <p className="text-sm text-muted-foreground">
            <span className="font-mono text-xs">@{person.login}</span>
            {!isBlocked && <>{person.fortyTwoLogin ? ` · 42: ${person.fortyTwoLogin}` : ""}{person.joinedAt ? ` · Here since ${formatDate(person.joinedAt)}` : ""}</>}
          </p>
          {shown && person.id && person.login && <FollowCounts userId={person.id} login={person.login} />}
        </div>
        {/* Actions get their own line on phones, so the name keeps its width. */}
        <div ref={actionsRef} className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {isMe && <Link to="/settings/profile" className={buttonVariants({ variant: "outline", size: "sm" })}>Edit profile</Link>}
          {!isMe && person.id && person.active && connect && <FollowButton userId={person.id} name={name} />}
          {!isMe && person.id && person.active && connect && <FriendButton userId={person.id} name={name} />}
          {!isMe && person.id && person.active && connect && <MessageButton userId={person.id} name={name} explain />}
          {/* Block is rare and destructive: it lives in the … menu, confirmed there, so the row fits one line on phones. */}
          {!isMe && person.id && (person.active || !isBlocked) && (
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`More for ${isolate(name)}`} className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
                <MoreHorizontalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              {/* Wide enough for "Block <name>" on one line, never wider than the screen; it opens toward the centre (S06 review) */}
              <DropdownMenuContent align="end" className="w-auto min-w-[220px] max-w-[calc(100vw-32px)]">
                {person.active && <DropdownMenuItem onClick={() => setReporting("USER")}><FlagIcon /> <span className="line-clamp-2 break-words">Report {isolate(name)}</span></DropdownMenuItem>}
                {person.active && person.avatarUrl && <DropdownMenuItem onClick={() => setReporting("PROFILE_PICTURE")}><ImageIcon /> <span className="truncate">Report picture</span></DropdownMenuItem>}
                {!isBlocked && <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}><BanIcon /> <span className="truncate">Block {isolate(name)}</span></DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>
      {person.id && reporting && (
        <ReportDialog targetType={reporting} targetId={person.id} open onOpenChange={(open) => { if (!open) setReporting(null); }} />
      )}
      <ConfirmDialog action="block them" open={confirming} title={`Block ${isolate(name)}?`} tone="danger"
                     finalFocus={() => unblockRef.current}                  // GP2-4: to Unblock, which took the menu's place
                     description={blockConsequence(name)}
                     confirmLabel="Block" onClose={() => setConfirming(false)}
                     onConfirm={() => block.mutateAsync({ userId: person.id ?? "", block: true }).then(() => { toast.success(`${isolate(name)} is blocked.`); })} />
      {!isMe && isBlocked ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/40 p-4 text-sm">
          <p className="flex-1">You blocked {isolate(name)}.</p>
          <Button ref={unblockRef} variant="outline" size="sm" busy={block.isPending} onClick={unblock}>Unblock</Button>
        </div>
      ) : !person.active ? (
        <p className="text-sm text-muted-foreground">This account isn't active.</p>
      ) : (
        <>
          {person.bio && <p dir="auto" className="text-sm whitespace-pre-wrap break-words"><LinkedText>{person.bio}</LinkedText></p>}
          <ProfileLinks links={look?.links ?? []} style={look?.linkStyle} />
          {pinned && (
            <section aria-labelledby="profile-pinned" className="space-y-2">
              <h2 id="profile-pinned" className="text-lg font-bold">Pinned</h2>
              <Link to={`/community/posts/${pinned.id}`} className="block rounded-xl border bg-card p-4 text-sm hover:bg-muted/50">
                {pinned.body?.trim()
                  ? <span dir="auto" className="line-clamp-4 break-words whitespace-pre-wrap">{pinned.body}</span>
                  // PR-c: a pictures-only post shows its first picture, or says what it is, never an empty card
                  : pinned.media?.find((m) => m.kind === "IMAGE" && m.url)
                    ? <img src={pinned.media.find((m) => m.kind === "IMAGE" && m.url)!.url} alt={`Picture from ${isolate(name)}`} className="max-h-40 rounded-lg object-cover" />
                    : <span className="text-muted-foreground">A post with pictures</span>}
                <span className="mt-2 block text-xs text-muted-foreground">{pinned.topic?.name} · {replies(pinned.replyCount ?? 0)}</span>
              </Link>
            </section>
          )}
          <BadgeList userId={profile.person?.id} />
          <section aria-labelledby="profile-clubs" className="space-y-3">
            <h2 id="profile-clubs" className="text-lg font-bold">Clubs</h2>
            {profile.clubs?.length ? (
              <ul className="grid gap-2 sm:grid-cols-2">
                {profile.clubs.map((club) => (
                  // GP2-3 (#1810): a card shrinks to the screen (a grid item doesn't, by default), its badges wrap under
                  <li key={club.id} className="min-w-0">
                    <Link to={club.shared ? `/c/${club.slug}` : `/clubs/${club.slug}/about`}
                          className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border bg-card p-3 hover:bg-muted/50">
                      <ClubAvatar name={club.name ?? ""} url={club.avatarUrl} size="sm" shape="square" />
                      <span className="min-w-0 flex-1 line-clamp-2 break-words font-medium">{club.name}</span>
                      {club.owner && <Badge variant="secondary"><CrownIcon aria-hidden="true" /> Owner</Badge>}
                      {club.archived && <Badge variant="outline">Archived</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No clubs you share yet.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** PR-b: "No replies", "1 reply", "3 replies". */
function replies(count: number): string {
  return count === 0 ? "No replies" : count === 1 ? "1 reply" : `${count} replies`;
}
