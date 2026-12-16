import { useQueryClient } from "@tanstack/react-query";
import { SEARCH_FIELD } from "@/shared/ui/input";
import { isolate, personName } from "@/shared/lib/bidi";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { ArrowLeftIcon, EllipsisIcon, SearchIcon, UsersIcon } from "lucide-react";
import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { PeopleView } from "@/features/community";
import { MessageButton } from "@/features/conversations";
import { type Friend, type FriendRequests, RemoveFriendDialog, useFollowStats, useFriendAction, useFriendRequests, useFriends } from "@/features/friends";
import { type Presence, PresenceAvatar, presenceLine, usePresence } from "@/features/presence";
import { blockConsequence, FollowList, useBlock, useProfile } from "@/features/profiles";
import { ReportDialog } from "@/features/reports";
import { previousPath } from "@/shared/lib/previousPath";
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
import { TabRow, tabClass } from "@/shared/ui/TabRow";
import { useUndoable } from "@/shared/ui/useUndoable";
import { toastError } from "@/shared/ui/toastError";
import { RelativeTime } from "@/shared/ui/RelativeTime";
import { byName as byNameCollated } from "@/shared/lib/collate";

type Person = NonNullable<Friend["person"]>;
type Request = NonNullable<FriendRequests["received"]>[number];

/** Search shows from this many friends up (E59-S01). */
const SEARCH_FROM = 10;

/** The tabs, in order, with their titles (the path is the tab's id, Friends at /people). */
const TITLES = { friends: "Friends", requests: "Friend requests", following: "Following", followers: "Followers", discover: "Find people" } as const;
type Tab = keyof typeof TITLES;

/**
 * /people (E59-S01, U-30): friends and friend requests in one place, out of Settings. Friends online first, each with
 * presence, custom status, Message and "…" (Remove friend, Block). Requests: those for me with the clubs we share,
 * and those I sent. E59-S02: my own Following and Followers, and Find people (who's around now, and search), which is
 * what Community's People view was.
 */
export function PeoplePage() {
  const { tab: param = "friends" } = useParams();
  const tab: Tab = param in TITLES ? (param as Tab) : "friends";
  useClearPushTag(tab === "requests" ? "friend" : undefined, { prefix: true });   // PN-1, NM-7: "friend" and friend:{id}
  const { data: me } = useMe();
  const { data: stats } = useFollowStats(me?.id);
  const requests = useFriendRequests();
  const friends = useFriends();
  const undo = useUndoable();                                    // declining offers Undo (E57-S03)
  const received = (Array.isArray(requests.data?.received) ? requests.data.received : []).filter((r) => !undo.isHidden(r.id ?? ""));
  const friendCount = Array.isArray(friends.data) ? friends.data.length : 0;
  usePageTitle(TITLES[tab], "People");
  const count = (n: number | null | undefined) => (n ? <small className="text-xs font-normal text-muted-foreground tabular-nums">{n}</small> : null);
  const tabs = [
    { path: "", id: "friends", label: "Friends", extra: count(friendCount) },
    { path: "requests", id: "requests", label: "Requests", extra: <CountBadge count={received.length} /> },
    { path: "following", id: "following", label: "Following", extra: count(stats?.following) },
    { path: "followers", id: "followers", label: "Followers", extra: count(stats?.followers) },
    { path: "discover", id: "discover", label: "Find people", extra: null },
  ];
  return (
    <>
      {/* One page at every width (E59-S03). On a phone it opens from Messages (PM-5), so it has a way back there */}
      <div className="mb-6 flex items-start gap-2">
        <BackToMessages />
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">People</h1>
          <p className="text-sm text-muted-foreground">Your friends, requests and the people you follow.</p>
        </div>
      </div>
      <TabRow label="People" className="mb-4">
        {tabs.map((t) => (
          <li key={t.id}>
            <Link to={t.path ? `/people/${t.path}` : "/people"} aria-current={tab === t.id ? "page" : undefined}
                  aria-label={t.id === "requests" && received.length > 0 ? `Requests, ${received.length} for you` : undefined}
                  className={tabClass(tab === t.id)}>
              {t.label}{t.extra}
            </Link>
          </li>
        ))}
      </TabRow>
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
      <EmptyState icon={UsersIcon} title="No friends yet" description="Find people from your clubs, or send a request from someone's profile."
                  action={<Link to="/people/discover" className={cn(buttonVariants({ variant: "outline" }))}>Find people</Link>} />
    );
  }
  const q = query.trim().toLowerCase();
  const shown = q ? list.filter((p) => `${p.displayName ?? ""} ${p.login ?? ""}`.toLowerCase().includes(q)) : list;
  const online = (p: Person) => { const s = presence?.get(p.id!)?.state; return !!s && s !== "OFFLINE"; };
  const byName = (a: Person, b: Person) => byNameCollated(a.displayName ?? a.login ?? "", b.displayName ?? b.login ?? "");
  const groups = [
    { title: "Online", people: shown.filter(online).sort(byName) },
    { title: "Offline", people: shown.filter((p) => !online(p)).sort(byName) },
  ];
  return (
    <div className="min-w-0 space-y-4">
      {list.length >= SEARCH_FROM && (
        <label className="flex h-10 max-w-sm items-center gap-2 rounded-lg border bg-card px-3 text-sm text-muted-foreground focus-within:border-ring focus-within:outline-2 focus-within:outline-solid focus-within:outline-ring">
          <SearchIcon aria-hidden="true" className="size-4" />
          <input type="search" {...SEARCH_FIELD} aria-label="Find a friend" placeholder="Find a friend" value={query} onChange={(e) => setQuery(e.target.value)}
                 className="min-w-0 flex-1 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground" />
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

function PersonAvatar({ person, presence, size = 40, withLine = false }: { person?: Person; presence?: Presence; size?: number; withLine?: boolean }) {
  return <PresenceAvatar name={person?.displayName ?? person?.login ?? "?"} url={person?.avatarUrl} presence={presence} size={size} withLine={withLine} />;
}

/** Name, @login and a line under: one person at the start of a row, linking to their profile. `wrap` lets the line take
 * two lines instead of cutting it (a request's shared clubs are why you'd accept it). */
function Who({ person, line, wrap = false }: { person?: Person; line: ReactNode; wrap?: boolean }) {
  const name = personName(person);
  return (
    <span className="min-w-0 flex-1 max-lg:large-text:basis-[calc(100%-40px-0.75rem)]">
      <span className="flex min-w-0 items-baseline gap-1.5 max-lg:large-text:flex-wrap">
        <Link to={`/u/${person?.login}`} className="line-clamp-2 break-words font-semibold hover:underline large-text:line-clamp-3">{name}</Link>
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
  const block = useBlock();
  const queryClient = useQueryClient();
  return (
    <PersonRow avatar={<PersonAvatar person={person} presence={presence} withLine />} name={name} login={person.login} line={presenceLine(presence)}
               tags={<AccountLabel label={person.label} className="ml-0" />} actions={<>
      <MessageButton userId={person.id!} friend name={name} className="max-sm:hidden" />
      <MessageButton userId={person.id!} friend iconOnly name={name} className="sm:hidden" />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More for ${isolate(name)}`} className="size-9 pointer-coarse:size-11" />}>
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setAsking("unfriend")}>Remove friend…</DropdownMenuItem>{/* #1671: it asks first */}
          <DropdownMenuItem variant="destructive" onClick={() => setAsking("block")}>Block</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* PF-1 (#1671): the one shared confirm, as a profile's Friends button */}
      <RemoveFriendDialog userId={person.id!} name={name} open={asking === "unfriend"} onClose={() => setAsking(null)} />
      <ConfirmDialog action="block them" open={asking === "block"} title={`Block ${isolate(name)}?`} tone="danger"
                     description={blockConsequence(person.displayName ?? person.login)}
                     confirmLabel="Block" busyLabel="Blocking…" onClose={() => setAsking(null)}
                     onConfirm={() => block.mutateAsync({ userId: person.id!, block: true }).then(() => {
                       void queryClient.invalidateQueries({ queryKey: ["friends"] });
                       toast.success(`${isolate(name)} is blocked.`);
                     })} />
    </>} />
  );
}

/** "In Chess Club and Robot Lab with you", from their profile's shared clubs; nothing when there are none. */
function SharedClubs({ login }: { login?: string }) {
  const { data } = useProfile(login ?? "");
  const shared = (data?.clubs ?? []).filter((c) => c.shared).map((c) => isolate(c.name ?? ""));   // PT-8: each name whole
  if (shared.length === 0) return null;
  const names = shared.length <= 2 ? shared.join(" and ") : `${shared.slice(0, 2).join(", ")} and ${shared.length - 2} more`;
  return <>In {names} with you</>;
}

type Undo = ReturnType<typeof useUndoable>;

function ReceivedRow({ request: r, undo, compact = false }: { request: Request; undo: Undo; compact?: boolean }) {
  const act = useFriendAction();
  const name = r.person?.displayName ?? r.person?.login ?? "they";
  const accept = () => act.mutate({ kind: "accept", requestId: r.id ?? "" },
                                  { onSuccess: () => toast.success(`You and ${isolate(name)} are friends.`), onError: (e) => toastError(e, "accept the request") });
  const decline = () => undo.run(r.id ?? "", { action: "decline the friend request",
    message: `Request from ${isolate(name)} declined.`, commit: () => act.mutateAsync({ kind: "decline", requestId: r.id ?? "" }),
  });
  return (
    <li className={cn("flex items-start gap-3 max-lg:large-text:flex-wrap", !compact && "px-3 py-3 sm:px-4")}>   {/* LT-8 (PT-8b) */}
      <PersonAvatar person={r.person} size={compact ? 36 : 44} />
      <span className="min-w-0 flex-1">
        <Who person={r.person} line={<SharedClubs login={r.person?.login} />} wrap />
        <span className="mt-2 flex gap-2">
          {/* both plain, as in the mockup: a list of requests isn't one primary action (E57-S06) */}
          {/* GP2-4 (#1810, PT-30): busy, not disabled, so focus stays on the pressed one while it works */}
          <Button variant="outline" size="sm" busy={act.isPending && act.variables?.kind === "accept"} aria-disabled={act.isPending || undefined}
                  onClick={() => { if (!act.isPending) accept(); }} className="pointer-coarse:h-11 pointer-coarse:px-4">Accept</Button>
          <Button variant="outline" size="sm" aria-disabled={act.isPending || undefined}
                  onClick={() => { if (!act.isPending) decline(); }} className="pointer-coarse:h-11 pointer-coarse:px-4">Decline</Button>
        </span>
      </span>
      {/* PB-1: a request from someone unwelcome can be blocked or reported from here */}
      {r.person?.id && <RequestMenu person={r.person} name={name} />}
    </li>
  );
}

function RequestMenu({ person, name }: { person: Person; name: string }) {
  const [asking, setAsking] = useState<"block" | "report" | null>(null);
  const block = useBlock();
  const queryClient = useQueryClient();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={`More for ${isolate(name)}`} className="size-9 shrink-0 pointer-coarse:size-11" />}>
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onClick={() => setAsking("block")}>Block {isolate(name)}…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setAsking("report")}>Report {isolate(name)}…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog action="block them" open={asking === "block"} title={`Block ${isolate(name)}?`} tone="danger"
                     description={blockConsequence(person.displayName ?? person.login)} confirmLabel="Block" busyLabel="Blocking…" onClose={() => setAsking(null)}
                     onConfirm={() => block.mutateAsync({ userId: person.id!, block: true }).then(() => {
                       void queryClient.invalidateQueries({ queryKey: ["friends"] });
                       toast.success(`${isolate(name)} is blocked.`);
                     })} />
      {asking === "report" && (
        <ReportDialog targetType="USER" targetId={person.id!} open onOpenChange={(open) => { if (!open) setAsking(null); }} />
      )}
    </>
  );
}

function RequestsTab({ requests, received, undo }: { requests: ReturnType<typeof useFriendRequests>; received: Request[]; undo: Undo }) {
  const act = useFriendAction();
  const sent = Array.isArray(requests.data?.sent) ? requests.data.sent : [];
  // GP2-4 (#1810): Accept, Decline and Cancel take their row away, so focus goes to the row now in its place (or the
  // one before, when it was the last), and to the empty state's title when none is left, never to the page
  const box = useRef<HTMLDivElement>(null);
  const at = useRef<number | null>(null);
  const total = received.length + sent.length;
  const before = useRef(total);
  useEffect(() => {
    const shrank = total < before.current;
    before.current = total;
    if (!shrank || at.current === null) return;
    const index = at.current;
    const id = window.setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const rows = [...(box.current?.querySelectorAll<HTMLElement>("li") ?? [])];
      const row = rows[Math.min(index, rows.length - 1)];
      const target = row?.querySelector<HTMLElement>("button, a[href]") ?? box.current?.querySelector<HTMLElement>("#no-friend-requests");
      target?.focus();
      at.current = null;
    }, 0);
    return () => window.clearTimeout(id);
  }, [total]);
  // which row the person is acting in, noted as focus enters it
  const noteRow = (event: FocusEvent<HTMLDivElement>) => {
    const row = (event.target as HTMLElement).closest("li");
    if (row && box.current) at.current = [...box.current.querySelectorAll("li")].indexOf(row);
  };
  if (requests.isPending) return <Skeleton className="h-48" />;
  if (requests.isError && !requests.data) return <ErrorState what="your friend requests" onRetry={requests.refetch} retrying={requests.isRefetching} />;
  if (received.length === 0 && sent.length === 0) {
    // as wide as the filled tab, so the page doesn't jump when the first request comes (design review)
    return (
      <div ref={box} className="max-w-2xl">
        {/* GP2-4a (#1810): the title itself takes focus (tabIndex -1) after the last request is answered */}
        <EmptyState icon={UsersIcon} title="No friend requests" titleId="no-friend-requests"
                    description="Requests people send you show here, and so do the ones you send." />
      </div>
    );
  }
  return (
    <div ref={box} onFocus={noteRow} className="max-w-2xl space-y-6">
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
              <PersonRow key={r.id} avatar={<PersonAvatar person={r.person} />} name={personName(r.person)} login={r.person?.login}
                         tags={<AccountLabel label={r.person?.label} className="ml-0" />} line={r.sentAt ? <>Sent <RelativeTime value={r.sentAt} /></> : "Sent"} actions={<>
                <Button variant="outline" size="sm" busy={act.isPending && act.variables?.kind === "cancel" && act.variables.requestId === r.id} aria-disabled={act.isPending || undefined}
                        className="pointer-coarse:h-11"
                        onClick={() => !act.isPending && act.mutate({ kind: "cancel", requestId: r.id ?? "" },
                                                  { onSuccess: () => toast.success("Friend request cancelled."), onError: (e) => toastError(e, "cancel the request") })}>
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
 * PM-5's back button, phones only: the browser's back when Messages is the page before (it restores the list's scroll
 * and data, NX-2), else Messages itself (a notification, a link, a fresh load).
 */
function BackToMessages() {
  const navigate = useNavigate();
  return (
    <Button variant="ghost" size="icon" aria-label="Back to Messages" className="-ml-2 size-11 shrink-0 sm:hidden"
            onClick={() => (previousPath() === "/messages" ? window.history.back() : navigate("/messages"))}>
      <ArrowLeftIcon aria-hidden="true" className="size-5" />
    </Button>
  );
}
