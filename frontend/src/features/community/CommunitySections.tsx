import { Link } from "@/shared/navigation";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";

/**
 * Phones only (E59-S03, U-30): Community's sections as chips, People first, then Posts. People is /people, the same page
 * as the top bar's People on a laptop, shown inside Community so the bottom bar keeps five places. Requests waiting
 * for me show as a count on the People chip.
 */
export function CommunitySections({ current }: { current: "people" | "posts" }) {
  const waiting = usePendingFriendRequests();
  const chip = (on: boolean) => cn(
    "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11",
    on ? "border-transparent bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
  );
  return (
    <nav aria-label="Community" className="flex gap-2 sm:hidden">
      <Link to="/people" aria-current={current === "people" ? "page" : undefined} className={chip(current === "people")}
            aria-label={waiting > 0 ? `People, ${waiting} ${waiting === 1 ? "request" : "requests"}` : undefined}>
        People<CountBadge count={waiting} />
      </Link>
      <Link to="/community" aria-current={current === "posts" ? "page" : undefined} className={chip(current === "posts")}>Posts</Link>
    </nav>
  );
}
