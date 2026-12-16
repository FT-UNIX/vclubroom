import { LockIcon, MoreHorizontalIcon, UsersRoundIcon, UserRoundXIcon } from "lucide-react";
import { CURRENT_TAB } from "@/shared/ui/currentMark";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { FollowButton, type FollowEntry, useFollowList, useRemoveFollower } from "@/features/friends";
import { type Presence, PresenceAvatar, presenceLine, usePresence } from "@/features/presence";
import { csrfHeader } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useDebounce } from "@/shared/lib/useDebounce";
import { cn } from "@/shared/lib/utils";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { PersonRow } from "@/shared/ui/PersonRow";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE_TITLES } from "@/shared/lib/pageTitles";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { useProfile } from "./api";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { toastError } from "@/shared/ui/toastError";
import { holdSend } from "@/shared/lib/heldSends";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";

const PAGE = 30;

/**
 * /u/{handle}/followers and /u/{handle}/following (E42-S07): a compact header, a tab for each list, and the list.
 */
export function FollowListPage({ kind }: { kind: "followers" | "following" }) {
  const { login = "" } = useParams();
  const { data: me } = useMe();
  const profileQuery = useProfile(login);
  const { data: profile, isPending: loadingProfile, error: profileError } = profileQuery;
  const person = profile?.person;
  if (loadingProfile) return <Skeleton className="h-48" />;
  // EO-28: a failure that isn't a 404 never reads as "Nobody by that name"
  const failed = profileError instanceof ApiError && profileError.status === 404 ? null : failedLoad(profileQuery, "this profile");
  if (failed) return failed;
  if (profileError instanceof ApiError && profileError.status === 404 || !person?.id) {
    // #1111 (NX-3, PF-1): as the profile itself says it, never confirming a login exists
    return <NotFoundState pageTitle={PAGE_TITLES.profileUnavailable} icon={UserRoundXIcon} title="This profile isn't available."
                          action={<Link to="/people" className="text-link text-sm underline underline-offset-4">← People</Link>} />;
  }
  const name = person.displayName ?? person.login ?? "";
  const tab = (to: string, label: string) => (
    <NavLink to={to} end className={({ isActive }) => cn("rounded-md px-3 py-1.5 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring pointer-coarse:min-h-11",
      isActive ? cn(CURRENT_TAB, "font-medium") : "text-muted-foreground hover:text-foreground")}>{label}</NavLink>
  );
  return (
    <div className="max-w-2xl space-y-4">
      <header className="flex items-center gap-3">
        <ClubAvatar name={name} url={person.avatarUrl} />
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 break-words text-lg font-bold">{name}</h1>
          <Link to={`/u/${person.login}`} className="text-link text-sm underline underline-offset-4">Back to profile</Link>
        </div>
      </header>
      <nav aria-label="Lists" className="inline-flex rounded-lg border p-0.5">
        {tab(`/u/${person.login}/followers`, "Followers")}
        {tab(`/u/${person.login}/following`, "Following")}
      </nav>
      <FollowList person={person} kind={kind} isMine={me?.id === person.id} me={me?.id} />
    </div>
  );
}

/**
 * One person's followers or following (E42-S07), newest follow first, with Load more, and search once a list is longer
 * than a page. On my own followers, "Remove follower" (with Undo: it only happens when the toast goes, or at once when
 * I leave the page); everywhere, Follow/Unfollow (with Undo). A list its owner keeps private says so (E42-S08). Also
 * the Following and Followers tabs of /people (E59-S02).
 */
export function FollowList({ person, kind, isMine, me }: {
  person: { id?: string; login?: string; displayName?: string | null }; kind: "followers" | "following"; isMine: boolean; me?: string;
}) {
  const [search, setSearch] = useState("");
  const q = useDebounce(search.trim());
  const list = useFollowList(person.id, kind, q);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const remove = useRemoveFollower();
  const pending = useRef<Set<string>>(new Set());          // removals waiting for their toast to close

  useEffect(() => {
    // Leaving the page (another route, closing the tab) sends the waiting removals at once: they must not get lost.
    const flush = () => {
      for (const id of pending.current) {
        void fetch(`/api/me/followers/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true, credentials: "same-origin", headers: csrfHeader() });
      }
      pending.current.clear();
    };
    window.addEventListener("pagehide", flush);
    const release = holdSend(() => pending.current.clear());         // #1398: another person now: none of these go
    return () => { window.removeEventListener("pagehide", flush); release(); flush(); };
  }, []);

  const name = person.displayName ?? person.login ?? "";
  const hidden = list.error instanceof ApiError && list.error.status === 403;
  const items = (list.data?.pages.flatMap((p) => p?.items ?? []) ?? []).filter((e) => !removed.has(e.person?.id ?? ""));
  const total = list.data?.pages[0]?.total ?? 0;
  const { data: presence } = usePresence(items.map((e) => e.person?.id).filter((id): id is string => !!id));

  function removeFollower(entry: FollowEntry) {
    const id = entry.person?.id ?? "";
    pending.current.add(id);
    setRemoved((r) => new Set(r).add(id));
    const commit = () => { if (pending.current.delete(id)) remove.mutate(id, { onError: (e) => { toastError(e, `remove ${isolate(entry.person?.displayName || "them")} from your followers`); setRemoved((r) => { const n = new Set(r); n.delete(id); return n; }); } }); };
    toast("Removed. They can follow you again; block them to stop that.", {
      duration: UNDO_MS,
      action: { label: "Undo", onClick: () => { pending.current.delete(id); setRemoved((r) => { const n = new Set(r); n.delete(id); return n; }); } },
      onAutoClose: commit,
      onDismiss: commit,
    });
  }

  if (hidden) {
    return <EmptyState icon={LockIcon} title={`${isolate(name)} keeps this list private.`}
                       description={<Link to={`/u/${person.login}`} className="text-link underline underline-offset-4">Back to profile</Link>} />;
  }
  if (list.isPending) return <Skeleton className="h-40" />;
  if (list.isError && !list.data) return <ErrorState what={kind === "followers" ? "the followers" : "who's followed"} onRetry={list.refetch} retrying={list.isRefetching} />;
  return (
    <div className="space-y-4">
      {(total > PAGE || q) && (
        <Input type="search" aria-label="Search this list" placeholder="Search this list" value={search}
               onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
      )}
      {items.length === 0 ? (
        <EmptyState icon={UsersRoundIcon} title={emptyText(kind, isMine, name, !!q)} description={isMine && !q ? emptyHint(kind) : undefined} />
      ) : (
        <ul aria-label={kind === "followers" ? "Followers" : "Following"} className="divide-y rounded-xl border bg-card">
          {items.map((entry) => (
            <Row key={entry.person?.id} entry={entry} me={me} presence={presence?.get(entry.person?.id ?? "")}
                 onRemove={isMine && kind === "followers" ? () => removeFollower(entry) : undefined} />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button variant="outline" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {list.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      )}
    </div>
  );
}

function emptyText(kind: "followers" | "following", mine: boolean, name: string, searching: boolean): string {
  if (searching) return "Nobody matches that.";
  if (kind === "followers") return mine ? "No followers yet." : `${isolate(name)} has no followers yet.`;
  return mine ? "You're not following anyone yet." : `${isolate(name)} isn't following anyone yet.`;
}

function emptyHint(kind: "followers" | "following"): string {
  return kind === "followers" ? "When people follow you, they'll show up here." : "Follow people from their profile, or find them in People › Find people.";
}

/** One person: the shared row with presence, label and "Follows you", Follow/Following (or "You"); my followers also get "…". */
function Row({ entry, me, presence, onRemove }: { entry: FollowEntry; me?: string; presence?: Presence; onRemove?: () => void }) {
  const p = entry.person ?? {};
  const name = p.displayName ?? p.login ?? "";
  return (
    <PersonRow avatar={<PresenceAvatar name={name} url={p.avatarUrl} presence={presence} withLine />} name={name} login={p.login ?? undefined}
               tags={<AccountLabel label={p.label} className="ml-0" />} hint={entry.followsMe && p.id !== me ? "Follows you" : undefined}
               line={presenceLine(presence)} actionsBelow        // PW-155 (#1074): the name keeps the row on phones
               actions={<>
                 {p.id === me ? <span className="min-w-28 text-center text-sm text-muted-foreground">You</span>
                   : p.id && <FollowButton userId={p.id} name={name} following={!!entry.followedByMe} />}
                 {onRemove && (
                   <DropdownMenu>
                     <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More for ${isolate(name)}`} className="size-9 pointer-coarse:size-11" />}>
                       <MoreHorizontalIcon aria-hidden="true" />
                     </DropdownMenuTrigger>
                     <DropdownMenuContent align="end">
                       <DropdownMenuItem onClick={onRemove}>Remove follower</DropdownMenuItem>
                     </DropdownMenuContent>
                   </DropdownMenu>
                 )}
               </>} />
  );
}

export function FollowersPage() {
  return <FollowListPage kind="followers" />;
}

export function FollowingPage() {
  return <FollowListPage kind="following" />;
}
