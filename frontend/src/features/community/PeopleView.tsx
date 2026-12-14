import { SearchIcon, UsersRoundIcon } from "lucide-react";
import { NoResults } from "@/shared/ui/NoResults";
import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { useSearchParams } from "@/shared/navigation";
import { MessageButton } from "@/features/conversations";
import { FollowButton, FriendButton } from "@/features/friends";
import { type Presence, PresenceAvatar, presenceLine, useActiveNow, usePresence } from "@/features/presence";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PersonRow } from "@/shared/ui/PersonRow";
import { Skeleton } from "@/shared/ui/skeleton";
import { ErrorState } from "@/shared/ui/ErrorState";

type PersonSummary = components["schemas"]["UserSummary"];

function useUserSearch(query: string) {
  const q = query.trim();
  return useQuery({
    queryKey: ["community", "people", q],
    queryFn: async () => (await api.GET("/api/users", { params: { query: { query: q, limit: 20 } } })).data ?? [],
    enabled: q.length >= 2,
  });
}

function Person({ person, presence, me }: { person: PersonSummary; presence?: Presence; me?: string }) {
  const name = person.displayName ?? person.login ?? "";
  return (
    <PersonRow avatar={<PresenceAvatar name={name} url={person.avatarUrl} presence={presence} withLine />} name={name} login={person.login}
               tags={<AccountLabel label={person.label} className="ml-0" />} line={presenceLine(presence)}
               actionsBelow actions={person.id && person.id !== me && <>
                 <FollowButton userId={person.id} name={name} />
                 <FriendButton userId={person.id} name={name} inList />
                 <MessageButton userId={person.id} name={name} className="max-sm:hidden" />
                 <MessageButton userId={person.id} iconOnly name={name} className="sm:hidden" />
               </>} />
  );
}

/** The Community tab's People view (E32-S05): find anyone by name or login, and see who's around now. */
export function PeopleView() {
  const { data: me } = useMe();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(() => params.get("q") ?? "");   // "Search everyone for …" from a club's members
  const deferred = useDeferredValue(query);
  const searching = deferred.trim().length >= 2;
  // load-state: both handle isError below, with Try again
  const { data: found = [], isFetching, isError: searchFailed, refetch: retrySearch } = useUserSearch(deferred);
  // load-state: handles isError below, with Try again
  const { data: active = [], isPending: activePending, isError: activeFailed, refetch: retryActive } = useActiveNow();
  const { data: foundPresence } = usePresence(searching ? found.map((p) => p.id) : []);

  return (
    <div className="space-y-4">
      <div className="relative">
        <SearchIcon aria-hidden="true" className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
        <Input aria-label="Find people" placeholder="Find people by name or login" value={query}
               onChange={(e) => setQuery(e.target.value)} className="pl-8" />
      </div>
      {/* SE-2: one letter searches nothing yet, so it says so (always there, so it's heard) */}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{query.trim().length === 1 ? "Type at least 2 letters." : ""}</p>
      {searching ? (
        searchFailed && found.length === 0 ? <ErrorState compact what="the people found" onRetry={retrySearch} /> :
        found.length === 0 ? (isFetching ? <Skeleton className="h-16" />
          : <NoResults compact query={deferred} onClear={() => setQuery("")} />) : (
          <ul aria-label="People found" className="divide-y rounded-xl border bg-card">
            {found.map((p) => <Person key={p.id} person={p} presence={foundPresence?.get(p.id ?? "")} me={me?.id} />)}
          </ul>
        )
      ) : (
        <section aria-labelledby="active-now" className="space-y-2">
          <h3 id="active-now" className="text-sm font-semibold">Active now</h3>
          {activePending ? <Skeleton className="h-24" /> : activeFailed && active.length === 0 ? (
            <ErrorState compact what="who's around" onRetry={retryActive} />
          ) : active.length === 0 ? (
            // PP-6 (#1110, U-153 A): only friends and people in my clubs show here, so the empty state says who would
            <EmptyState icon={UsersRoundIcon} title="Nobody's around right now"
                        description="Friends and people in your clubs show here when they're online. Search by name or login above, or post in Community and see who answers." />
          ) : (
            <ul aria-label="Active now" className="divide-y rounded-xl border bg-card">
              {active.map((a) => a.person && <Person key={a.person.id} person={a.person} presence={a.presence} me={me?.id} />)}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
