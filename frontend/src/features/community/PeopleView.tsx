import { SearchIcon, UsersRoundIcon } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMe } from "@/features/auth";
import { MessageButton } from "@/features/conversations";
import { FollowButton, FriendButton } from "@/features/friends";
import { CustomStatus, type Presence, PresenceDot, presenceLabel, useActiveNow, usePresence } from "@/features/presence";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Skeleton } from "@/shared/ui/skeleton";
import { ErrorState } from "@/shared/ui/ErrorState";

type Person = components["schemas"]["UserSummary"];

function useUserSearch(query: string) {
  const q = query.trim();
  return useQuery({
    queryKey: ["community", "people", q],
    queryFn: async () => (await api.GET("/api/users", { params: { query: { query: q, limit: 20 } } })).data ?? [],
    enabled: q.length >= 2,
  });
}

function PersonRow({ person, presence, me }: { person: Person; presence?: Presence; me?: string }) {
  const name = person.displayName ?? person.login ?? "";
  return (
    <li className="flex flex-wrap items-center gap-3 p-3">
      <span className="relative shrink-0">
        <ClubAvatar name={name} url={person.avatarUrl} />
        <PresenceDot presence={presence} className="absolute -right-0.5 -bottom-0.5" />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <PersonLink login={person.login} name={name} className="font-medium" />
        <span className="ml-1.5 text-muted-foreground">@{person.login} · {presenceLabel(presence)}</span>
        <CustomStatus presence={presence} className="block truncate text-xs" />
      </div>
      {person.id && person.id !== me && (
        <div className="flex gap-1.5">
          <FollowButton userId={person.id} name={name} />
          <FriendButton userId={person.id} name={name} />
          <MessageButton userId={person.id} />
        </div>
      )}
    </li>
  );
}

/** The Community tab's People view (E32-S05): find anyone by name or login, and see who's around now. */
export function PeopleView() {
  const { data: me } = useMe();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const searching = deferred.trim().length >= 2;
  const { data: found = [], isFetching, isError: searchFailed, refetch: retrySearch } = useUserSearch(deferred);
  const { data: active = [], isPending: activePending, isError: activeFailed, refetch: retryActive } = useActiveNow();
  const { data: foundPresence } = usePresence(searching ? found.map((p) => p.id) : []);

  return (
    <div className="space-y-4">
      <div className="relative">
        <SearchIcon aria-hidden="true" className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
        <Input aria-label="Find people" placeholder="Find people by name or login" value={query}
               onChange={(e) => setQuery(e.target.value)} className="pl-8" />
      </div>
      {searching ? (
        searchFailed && found.length === 0 ? <ErrorState compact what="the people found" onRetry={retrySearch} /> :
        found.length === 0 ? (isFetching ? <Skeleton className="h-16" />
          : <p className="text-sm text-muted-foreground">Nobody matches “{deferred.trim()}”.</p>) : (
          <ul aria-label="People found" className="divide-y rounded-xl border">
            {found.map((p) => <PersonRow key={p.id} person={p} presence={foundPresence?.get(p.id ?? "")} me={me?.id} />)}
          </ul>
        )
      ) : (
        <section aria-labelledby="active-now" className="space-y-2">
          <h3 id="active-now" className="text-sm font-semibold">Active now</h3>
          {activePending ? <Skeleton className="h-24" /> : activeFailed && active.length === 0 ? (
            <ErrorState compact what="who's around" onRetry={retryActive} />
          ) : active.length === 0 ? (
            <EmptyState icon={UsersRoundIcon} title="It's quiet right now" description="Search for someone above, or post in the Community and see who answers." />
          ) : (
            <ul aria-label="Active now" className="divide-y rounded-xl border">
              {active.map((a) => a.person && <PersonRow key={a.person.id} person={a.person} presence={a.presence} me={me?.id} />)}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
