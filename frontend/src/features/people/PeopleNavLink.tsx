import { NavLink } from "@/shared/navigation";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { friendRequests } from "@/shared/lib/countNames";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";

/**
 * People in the top bar (E59-S03), last of the six (PM-1, E59-S10); active on /people and all its tabs. Friend
 * requests waiting for me show as the shared count badge, and the link says how many.
 */
export function PeopleNavLink({ className }: { className: (state: { isActive: boolean }) => string }) {
  const waiting = usePendingFriendRequests();
  return (
    <NavLink to="/people" className={(state) => cn(className(state), "inline-flex items-center gap-1")}
             aria-label={waiting > 0 ? `People, ${friendRequests(waiting)}` : undefined}>
      People
      <CountBadge count={waiting} />
    </NavLink>
  );
}
