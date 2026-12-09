import { UsersIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { friendRequests } from "@/shared/lib/countNames";
import { forgetPeopleMovedHint } from "@/shared/lib/peopleMovedHint";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";

/**
 * PM-3 (E59-S12): People from Messages, phones only (wide screens have People in the top bar). An outline button with
 * the incoming requests counted, opening Requests when there are some. Where the header row is too narrow for its label
 * (under 360 px, or larger text, measured in rem by the row's container query) it's a 44 px icon with the badge on its
 * corner, same name. Never a filled primary: New message's dialog is the page's.
 */
export function PeopleButton() {
  const waiting = usePendingFriendRequests();
  return (
    <Link to={waiting > 0 ? "/people/requests" : "/people"} onClick={forgetPeopleMovedHint}
          aria-label={waiting > 0 ? `People, ${friendRequests(waiting)}` : "People"}
          className={cn(
            "relative inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg border border-muted-foreground px-3 text-sm font-semibold outline-none sm:hidden",
            "hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 @max-[20.5rem]:w-11 @max-[20.5rem]:justify-center @max-[20.5rem]:px-0",
          )}>
      <UsersIcon aria-hidden="true" className="size-[1.125rem] shrink-0" />
      <span className="@max-[20.5rem]:hidden">People</span>
      <CountBadge count={waiting} className="@max-[20.5rem]:absolute @max-[20.5rem]:-top-1.5 @max-[20.5rem]:-right-1.5 @max-[20.5rem]:ring-2 @max-[20.5rem]:ring-card" />
    </Link>
  );
}
