import { useState } from "react";
import { NoResults } from "@/shared/ui/NoResults";
import { useDebounce } from "@/shared/lib/useDebounce";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Input } from "@/shared/ui/input";
import { type UserSummary, useMemberSearch, useUserSearch } from "./api";
import { AccountLabel } from "@/shared/ui/AccountLabel";

/**
 * Search people by login or name and pick one. With a clubId it searches that club's members: without the owners
 * (ownership invitations) unless includeOwners (groups). Without a clubId, everyone.
 */
export function UserPicker({ value, onChange, label = "Search people", clubId, includeOwners = false, id, error }: {
  value: UserSummary | null;
  onChange: (user: UserSummary | null) => void;
  label?: string;
  clubId?: string;
  includeOwners?: boolean;
  /** The search field's id, so a form can send focus to it. */
  id?: string;
  /** OW-2 (PT-30): why the action next to it didn't run, e.g. "Choose someone first.", said under the field. */
  error?: string | null;
}) {
  const [text, setText] = useState("");
  const query = useDebounce(text, 300);
  const everyone = useUserSearch(clubId ? "" : query);
  const members = useMemberSearch(clubId ?? "", clubId ? query : "", includeOwners);
  const { data: users = [], isFetching } = clubId ? members : everyone;

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-lg border p-2">
        <Person user={value} />
        <Button variant="ghost" size="sm" onClick={() => onChange(null)}>Change</Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Input id={id} type="search" aria-label={label} placeholder="Login or name…" value={text} onChange={(event) => setText(event.target.value)}
             aria-invalid={error ? true : undefined} aria-describedby={error && id ? `${id}-error` : undefined} />
      {error && <p id={id ? `${id}-error` : undefined} className="text-xs font-medium text-destructive-ink">{error}</p>}
      {/* SE-2: one letter searches nothing yet, so it says so instead of looking broken (always there, so it's heard) */}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{text.trim().length === 1 ? "Type at least 2 letters." : ""}</p>
      {query.trim().length >= 2 && (users.length === 0
        ? (isFetching ? <p className="text-sm text-muted-foreground">Searching…</p> : <NoResults compact query={query} onClear={() => setText("")} />)
        : (
          <ul className="divide-y rounded-lg border" aria-label="People found">
            {users.map((user) => (
              <li key={user.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 p-2 text-left outline-hidden hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
                  onClick={() => {
                    onChange(user);
                    setText("");
                  }}
                >
                  <Person user={user} />
                </button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

function Person({ user }: { user: UserSummary }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3 text-sm">
      <ClubAvatar name={user.displayName ?? ""} url={user.avatarUrl} size="sm" />
      <span className="line-clamp-2 break-words"><span className="font-medium">{user.displayName}</span><AccountLabel label={user.label} /> <span className="text-muted-foreground">@{user.login}</span></span>
    </span>
  );
}
