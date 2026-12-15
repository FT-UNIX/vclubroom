import { NavLink } from "@/shared/navigation";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { friendRequests } from "@/shared/lib/countNames";
import { cn } from "@/shared/lib/utils";
import { BadgeSlot, CountBadge } from "@/shared/ui/CountBadge";

/**
 * People in the top bar (E59-S03), last of the six (PM-1, E59-S10); active on /people and all its tabs. Friend
 * requests waiting for me show as the shared count badge, and the link says how many.
 */
export function PeopleNavLink({ className, live = true }: {
  className: (state: { isActive: boolean }) => string;
  /** U-293 A (#1436): false once the session ended, so no private count asks again or stays shown */
  live?: boolean;
}) {
  const waiting = usePendingFriendRequests(live);
  return (
    <NavLink to="/people" className={(state) => cn(className(state), "inline-flex items-center gap-1")}
             aria-label={waiting > 0 ? `People, ${friendRequests(waiting)}` : undefined}>
      People
      <BadgeSlot><CountBadge count={waiting} /></BadgeSlot>
    </NavLink>
  );
}
