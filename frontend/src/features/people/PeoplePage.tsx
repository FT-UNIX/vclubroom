import { useQueryClient } from "@tanstack/react-query";
import { EllipsisIcon, SearchIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { CommunitySections, PeopleView } from "@/features/community";
import { MessageButton } from "@/features/conversations";
import { type Friend, type FriendRequests, useFollowStats, useFriendAction, useFriendRequests, useFriends } from "@/features/friends";
import { type Presence, PresenceAvatar, presenceLine, usePresence } from "@/features/presence";
import { FollowList, useBlock, useProfile } from "@/features/profiles";
import { formatRelative } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { CountBadge } from "@/shared/ui/CountBadge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ErrorState } from "@/shared/ui/ErrorState";
import { PersonRow } from "@/shared/ui/PersonRow";
import { Skeleton } from "@/shared/ui/skeleton";
import { useUndoable } from "@/shared/ui/useUndoable";

type Person = NonNullable<Friend["person"]>;
type Request = NonNullable<FriendRequests["received"]>[number];

/** Search shows from this many friends up (E59-S01). */
const SEARCH_FROM = 10;

/** The tabs, in order, with their titles (the path is the tab's id, Friends at /people). */
const TITLES = { friends: "Friends", requests: "Friend requests", following: "Following", followers: "Followers", discover: "Discover" } as const;
type Tab = keyof typeof TITLES;

/**
 * /people (E59-S01, U-30): friends and friend requests in one place, out of Settings. Friends online first, each with
 * presence, custom status, Message and "…" (Remove friend, Block). Requests: those for me with the clubs we share,
 * and those I sent. E59-S02: my own Following and Followers, and Discover (who's around now, and search), which is
 * what Community's People view was.
 */
export function PeoplePage() {
  const { tab: param = "friends" } = useParams();
  const tab: Tab = param in TITLES ? (param as Tab) : "friends";
  const { data: me } = useMe();
  const { data: stats } = useFollowStats(me?.id);
  const requests = useFriendRequests();
  const friends = useFriends();
  const undo = useUndoable();                                    // declining offers Undo (E57-S03)
  const received = (Array.isArray(requests.data?.received) ? requests.data.received : []).filter((r) => !undo.isHidden(r.id ?? ""));
  const friendCount = Array.isArray(friends.data) ? friends.data.length : 0;
  usePageTitle(TITLES[tab], "People");
  const fade = useEdgeFade<HTMLElement>();
  const count = (n: number | null | undefined) => (n ? <small className="text-xs font-normal text-muted-foreground tabular-nums">{n}</small> : null);
  const tabs = [
    { path: "", id: "friends", label: "Friends", extra: count(friendCount) },
    { path: "requests", id: "requests", label: "Requests", extra: <CountBadge count={received.length} /> },
    { path: "following", id: "following", label: "Following", extra: count(stats?.following) },
    { path: "followers", id: "followers", label: "Followers", extra: count(stats?.followers) },
    { path: "discover", id: "discover", label: "Discover", extra: null },
  ];
  return (
    <>
      {/* E59-S03: one page at every width. On a phone it sits inside Community (the bottom bar keeps five places), so
          the heading reads Community there, with Community's People · Posts chips under it. */}
      <div className="mb-6 flex"><div className="space-y-1">{/* PageHeader's box, so the chips sit where Community's do */}
        <h1 className="text-2xl font-semibold tracking-tight"><span className="sm:hidden">Community</span><span className="max-sm:hidden">People</span></h1>
        <p className="text-sm text-muted-foreground"><span className="max-sm:hidden">Your friends, requests and the people you follow.</span></p>
      </div></div>
      <div className="mb-3 empty:hidden sm:hidden"><CommunitySections current="people" /></div>
      <nav ref={fade.ref} onScroll={fade.update} aria-label="People" style={fade.style}
           className="-mx-4 mb-4 overflow-x-auto border-b px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {tabs.map((t) => (
            <li key={t.id}>
              <Link to={t.path ? `/people/${t.path}` : "/people"} aria-current={tab === t.id ? "page" : undefined}
                    aria-label={t.id === "requests" && received.length > 0 ? `Requests, ${received.length} for you` : undefined}
                    className={cn("relative flex min-h-11 items-center gap-1.5 px-3 text-sm font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                                  tab === t.id ? "text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:bg-primary" : "text-muted-foreground hover:text-foreground")}>
                {t.label}{t.extra}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {tab === "requests" ? <RequestsTab requests={requests} received={received} undo={undo} />
        : tab === "following" || tab === "followers" ? (
          <div className="max-w-2xl">
            {me?.id ? <FollowList person={me} kind={tab} isMine me={me.id} /> : <Skeleton className="h-40" />}
          </div>
        )
        : tab === "discover" ? <div className="max-w-2xl"><PeopleView /></div>
        : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
            <FriendsTab friends={friends} />
            {/* laptops: what waits for me beside the list, as in the mockup */}
            {received.length > 0 && (
              <aside aria-labelledby="requests-aside" className="hidden rounded-xl border bg-card p-4 lg:block">
                <h2 id="requests-aside" className="mb-2 flex items-center gap-2 font-semibold">Requests for you <CountBadge count={received.length} /></h2>
                <ul className="space-y-3">
                  {received.map((r) => <ReceivedRow key={r.id} request={r} undo={undo} compact />)}
                </ul>
              </aside>
            )}
          </div>
        )}
    </>
  );
}

function FriendsTab({ friends }: { friends: ReturnType<typeof useFriends> }) {
  const [query, setQuery] = useState("");
  const list = (Array.isArray(friends.data) ? friends.data : []).map((f) => f.person).filter((p): p is Person => !!p?.id);
  const { data: presence } = usePresence(list.map((p) => p.id));
  if (friends.isPending) return <Skeleton className="h-64" />;
  if (friends.isError && !friends.data) return <ErrorState what="your friends" onRetry={friends.refetch} retrying={friends.isRefetching} />;
  if (list.length === 0) {
    return (
      <EmptyState icon={UsersIcon} title="No friends yet" description="Find people from your clubs in Discover, or send a request from someone's profile."
                  action={<Link to="/people/discover" className={cn(buttonVariants({ variant: "outline" }))}>Find people</Link>} />
    );
  }
  const q = query.trim().toLowerCase();
  const shown = q ? list.filter((p) => `${p.displayName ?? ""} ${p.login ?? ""}`.toLowerCase().includes(q)) : list;
  const online = (p: Person) => { const s = presence?.get(p.id!)?.state; return !!s && s !== "OFFLINE"; };
  const byName = (a: Person, b: Person) => (a.displayName ?? a.login ?? "").localeCompare(b.displayName ?? b.login ?? "");
  const groups = [
    { title: "Online", people: shown.filter(online).sort(byName) },
    { title: "Offline", people: shown.filter((p) => !online(p)).sort(byName) },
  ];
  return (
    <div className="min-w-0 space-y-4">
      {list.length >= SEARCH_FROM && (
        <label className="flex h-10 max-w-sm items-center gap-2 rounded-lg border bg-card px-3 text-sm text-muted-foreground focus-within:border-ring">
          <SearchIcon aria-hidden="true" className="size-4" />
          <input type="search" aria-label="Find a friend" placeholder="Find a friend" value={query} onChange={(e) => setQuery(e.target.value)}
                 className="min-w-0 flex-1 bg-transparent text-foreground outline-none" />
        </label>
      )}
      {shown.length === 0 && <p className="text-sm text-muted-foreground">No friend matches “{query.trim()}”.</p>}
      {groups.filter((g) => g.people.length > 0).map((g) => (
        <section key={g.title} aria-labelledby={`friends-${g.title}`} className="space-y-2">
          <h2 id={`friends-${g.title}`} className="text-sm font-semibold text-muted-foreground">{g.title} · {g.people.length}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {g.people.map((p) => <FriendRow key={p.id} person={p} presence={presence?.get(p.id!)} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function PersonAvatar({ person, presence, size = 40 }: { person?: Person; presence?: Presence; size?: number }) {
  return <PresenceAvatar name={person?.displayName ?? person?.login ?? "?"} url={person?.avatarUrl} presence={presence} size={size} />;
}

/** Name, @login and a line under: one person at the start of a row, linking to their profile. `wrap` lets the line take
 * two lines instead of cutting it (a request's shared clubs are why you'd accept it). */
function Who({ person, line, wrap = false }: { person?: Person; line: ReactNode; wrap?: boolean }) {
  const name = person?.displayName ?? person?.login ?? "Someone";
  return (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-baseline gap-1.5">
        <Link to={`/u/${person?.login}`} className="truncate font-semibold hover:underline">{name}</Link>
        <AccountLabel label={person?.label} />
        {person?.login && <span className="hidden truncate font-mono text-xs text-muted-foreground sm:inline">@{person.login}</span>}
      </span>
      <span className={cn("block text-sm text-muted-foreground", wrap ? "line-clamp-2" : "truncate")}>{line}</span>
    </span>
  );
}

function FriendRow({ person, presence }: { person: Person; presence?: Presence }) {
  const name = person.displayName ?? person.login ?? "them";
  const [asking, setAsking] = useState<"unfriend" | "block" | null>(null);
  const act = useFriendAction();
  const block = useBlock();
  const queryClient = useQueryClient();
  return (
    <PersonRow avatar={<PersonAvatar person={person} presence={presence} />} name={name} login={person.login} line={presenceLine(presence)}
               tags={<AccountLabel label={person.label} className="ml-0" />} actions={<>
      <MessageButton userId={person.id!} friend name={name} className="max-sm:hidden" />
      <MessageButton userId={person.id!} friend iconOnly name={name} className="sm:hidden" />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More for ${name}`} className="size-9 pointer-coarse:size-11" />}>
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setAsking("unfriend")}>Remove friend</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setAsking("block")}>Block</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog open={asking === "unfriend"} title={`Remove ${name} as a friend?`}
                     description="They aren't told. You can send them a friend request again later."
                     confirmLabel="Remove friend" busyLabel="Removing…" onClose={() => setAsking(null)}
                     onConfirm={() => act.mutateAsync({ kind: "unfriend", userId: person.id! }).then(() => { toast.success(`${name} is no longer your friend.`); })} />
      <ConfirmDialog open={asking === "block"} title={`Block ${name}?`}
                     description="What they write is collapsed for you, and they won't be able to message you or send you a friend request. They aren't told. You can unblock them any time."
                     confirmLabel="Block" busyLabel="Blocking…" onClose={() => setAsking(null)}
                     onConfirm={() => block.mutateAsync({ userId: person.id!, block: true }).then(() => {
                       void queryClient.invalidateQueries({ queryKey: ["friends"] });
                       toast.success(`${name} is blocked.`);
                     })} />
    </>} />
  );
}

/** "In Chess Club and Robot Lab with you", from their profile's shared clubs; nothing when there are none. */
function SharedClubs({ login }: { login?: string }) {
  const { data } = useProfile(login ?? "");
  const shared = (data?.clubs ?? []).filter((c) => c.shared).map((c) => c.name ?? "");
  if (shared.length === 0) return null;
  const names = shared.length <= 2 ? shared.join(" and ") : `${shared.slice(0, 2).join(", ")} and ${shared.length - 2} more`;
  return <>In {names} with you</>;
}

type Undo = ReturnType<typeof useUndoable>;

function ReceivedRow({ request: r, undo, compact = false }: { request: Request; undo: Undo; compact?: boolean }) {
  const act = useFriendAction();
  const name = r.person?.displayName ?? r.person?.login ?? "they";
  const accept = () => act.mutate({ kind: "accept", requestId: r.id ?? "" },
                                  { onSuccess: () => toast.success(`You and ${name} are friends.`), onError: (e) => toast.error(e.message) });
  const decline = () => undo.run(r.id ?? "", {
    message: `Request from ${name} declined.`, commit: () => act.mutateAsync({ kind: "decline", requestId: r.id ?? "" }),
  });
  return (
    <li className={cn("flex items-start gap-3", !compact && "px-3 py-3 sm:px-4")}>
      <PersonAvatar person={r.person} size={compact ? 36 : 44} />
      <span className="min-w-0 flex-1">
        <Who person={r.person} line={<SharedClubs login={r.person?.login} />} wrap />
        <span className="mt-2 flex gap-2">
          {/* both plain, as in the mockup: a list of requests isn't one primary action (E57-S06) */}
          <Button variant="outline" size="sm" disabled={act.isPending} onClick={accept} className="pointer-coarse:h-11 pointer-coarse:px-4">Accept</Button>
          <Button variant="outline" size="sm" disabled={act.isPending} onClick={decline} className="pointer-coarse:h-11 pointer-coarse:px-4">Decline</Button>
        </span>
      </span>
    </li>
  );
}

function RequestsTab({ requests, received, undo }: { requests: ReturnType<typeof useFriendRequests>; received: Request[]; undo: Undo }) {
  const act = useFriendAction();
  const sent = Array.isArray(requests.data?.sent) ? requests.data.sent : [];
  if (requests.isPending) return <Skeleton className="h-48" />;
  if (requests.isError && !requests.data) return <ErrorState what="your friend requests" onRetry={requests.refetch} retrying={requests.isRefetching} />;
  if (received.length === 0 && sent.length === 0) {
    // as wide as the filled tab, so the page doesn't jump when the first request comes (design review)
    return (
      <div className="max-w-2xl">
        <EmptyState icon={UsersIcon} title="No friend requests" description="Requests people send you show here, and so do the ones you send." />
      </div>
    );
  }
  return (
    <div className="max-w-2xl space-y-6">
      {received.length > 0 && (
        <section aria-labelledby="requests-for-you" className="space-y-2">
          <h2 id="requests-for-you" className="text-sm font-semibold text-muted-foreground">For you · {received.length}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {received.map((r) => <ReceivedRow key={r.id} request={r} undo={undo} />)}
          </ul>
        </section>
      )}
      {sent.length > 0 && (
        <section aria-labelledby="requests-sent" className="space-y-2">
          <h2 id="requests-sent" className="text-sm font-semibold text-muted-foreground">You sent · {sent.length}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {sent.map((r) => (
              <PersonRow key={r.id} avatar={<PersonAvatar person={r.person} />} name={r.person?.displayName ?? r.person?.login ?? "Someone"} login={r.person?.login}
                         tags={<AccountLabel label={r.person?.label} className="ml-0" />} line={r.sentAt ? `Sent ${formatRelative(r.sentAt)}` : "Sent"} actions={<>
                <Button variant="outline" size="sm" disabled={act.isPending} className="pointer-coarse:h-11"
                        onClick={() => act.mutate({ kind: "cancel", requestId: r.id ?? "" },
                                                  { onSuccess: () => toast.success("Friend request cancelled."), onError: (e) => toast.error(e.message) })}>
                  Cancel
                </Button>
              </>} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * A 24 px fade on whichever edge of a sideways-scrolling row has more to see (E59-S03 design review): on a phone the
 * tab row is wider than the screen, and the fade says so. Nothing when it all fits.
 */
function useEdgeFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 1, end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [update]);
  const mask = edges.start || edges.end
    ? `linear-gradient(to right, ${edges.start ? "transparent, black 24px" : "black"}, ${edges.end ? "black calc(100% - 24px), transparent" : "black"})`
    : undefined;
  return { ref, update, style: mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined };
}
