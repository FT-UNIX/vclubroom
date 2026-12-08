import { LockIcon, MoreHorizontalIcon, UsersRoundIcon, UserRoundXIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, useParams } from "react-router";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { type FollowEntry, useFollow, useFollowList, useRemoveFollower } from "@/features/friends";
import { csrfHeader } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useDebounce } from "@/shared/lib/useDebounce";
import { cn } from "@/shared/lib/utils";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { useProfile } from "./api";

const PAGE = 30;

/**
 * /u/{handle}/followers and /u/{handle}/following (E42-S07): a compact header, a tab for each list, and the list.
 */
export function FollowListPage({ kind }: { kind: "followers" | "following" }) {
  const { login = "" } = useParams();
  const { data: me } = useMe();
  const { data: profile, isPending: loadingProfile, error: profileError } = useProfile(login);
  const person = profile?.person;
  if (loadingProfile) return <Skeleton className="h-48" />;
  if (profileError instanceof ApiError && profileError.status === 404 || !person?.id) {
    return <EmptyState icon={UserRoundXIcon} title="Nobody by that name" description={`There's no one with the login @${login}.`} />;
  }
  const name = person.displayName ?? person.login ?? "";
  const tab = (to: string, label: string) => (
    <NavLink to={to} end className={({ isActive }) => cn("rounded-md px-3 py-1.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
      isActive ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>{label}</NavLink>
  );
  return (
    <div className="max-w-2xl space-y-4">
      <header className="flex items-center gap-3">
        <ClubAvatar name={name} url={person.avatarUrl} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold">{name}</h1>
          <Link to={`/u/${person.login}`} className="text-sm text-muted-foreground underline underline-offset-4">Back to profile</Link>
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
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, []);

  const name = person.displayName ?? person.login ?? "";
  const hidden = list.error instanceof ApiError && list.error.status === 403;
  const items = (list.data?.pages.flatMap((p) => p?.items ?? []) ?? []).filter((e) => !removed.has(e.person?.id ?? ""));
  const total = list.data?.pages[0]?.total ?? 0;

  function removeFollower(entry: FollowEntry) {
    const id = entry.person?.id ?? "";
    pending.current.add(id);
    setRemoved((r) => new Set(r).add(id));
    const commit = () => { if (pending.current.delete(id)) remove.mutate(id, { onError: (e) => { toast.error(e.message); setRemoved((r) => { const n = new Set(r); n.delete(id); return n; }); } }); };
    toast("Removed. They can follow you again; block them to stop that.", {
      duration: 5000,
      action: { label: "Undo", onClick: () => { pending.current.delete(id); setRemoved((r) => { const n = new Set(r); n.delete(id); return n; }); } },
      onAutoClose: commit,
      onDismiss: commit,
    });
  }

  if (hidden) {
    return <EmptyState icon={LockIcon} title={`${name} keeps this list private.`}
                       description={<Link to={`/u/${person.login}`} className="underline underline-offset-4">Back to profile</Link>} />;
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
            <Row key={entry.person?.id} entry={entry} me={me}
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
  if (kind === "followers") return mine ? "No followers yet." : `${name} has no followers yet.`;
  return mine ? "You're not following anyone yet." : `${name} isn't following anyone yet.`;
}

function emptyHint(kind: "followers" | "following"): string {
  return kind === "followers" ? "When people follow you, they'll show up here." : "Follow people from their profile, or find them in Discover.";
}

/** One person: picture, name, @handle, label, "Follows you", and Follow/Following (or "You"); my followers also get "…". */
function Row({ entry, me, onRemove }: { entry: FollowEntry; me?: string; onRemove?: () => void }) {
  const p = entry.person ?? {};
  const name = p.displayName ?? p.login ?? "";
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <ClubAvatar name={name} url={p.avatarUrl} />
      <div className="min-w-0 flex-1">
        <Link to={`/u/${p.login}`} className="block truncate text-sm font-medium hover:underline">
          {name}<AccountLabel label={p.label} className="ml-1.5" />
        </Link>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">@{p.login}</span>
          {entry.followsMe && p.id !== me && <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5">Follows you</span>}
        </p>
      </div>
      {p.id === me ? <span className="text-sm text-muted-foreground">You</span>
        : p.id && <FollowToggle userId={p.id} name={name} initial={!!entry.followedByMe} />}
      {onRemove && (
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`More for ${name}`} className={buttonVariants({ variant: "ghost", size: "icon" })}>
            <MoreHorizontalIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onRemove}>Remove follower</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

/** Follow, or Following (Unfollow on hover or focus), with Undo after unfollowing. */
function FollowToggle({ userId, name, initial }: { userId: string; name: string; initial: boolean }) {
  const follow = useFollow(userId);
  const [following, setFollowing] = useState(initial);
  const change = (next: boolean, undo = true) => follow.mutate(next, {
    onSuccess: () => {
      setFollowing(next);
      if (!next && undo) toast(`Unfollowed ${name}.`, { duration: 5000, action: { label: "Undo", onClick: () => change(true, false) } });
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Button size="sm" variant={following ? "outline" : "default"} disabled={follow.isPending} className="group min-w-24"
            aria-label={following ? `Unfollow ${name}` : `Follow ${name}`} onClick={() => change(!following)}>
      {following ? <><span className="group-hover:hidden group-focus-visible:hidden">Following</span><span className="hidden group-hover:inline group-focus-visible:inline">Unfollow</span></> : "Follow"}
    </Button>
  );
}

export function FollowersPage() {
  return <FollowListPage kind="followers" />;
}

export function FollowingPage() {
  return <FollowListPage kind="following" />;
}
