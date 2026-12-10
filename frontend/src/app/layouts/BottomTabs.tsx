import { CalendarDaysIcon, HouseIcon, LayoutGridIcon, type LucideIcon, MessageCircleIcon, SparklesIcon } from "lucide-react";
import { useEffect } from "react";
import { Link, useLocation } from "@/shared/navigation";
import { useUnreadConversations } from "@/features/conversations";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { friendRequests, unreadConversations } from "@/shared/lib/countNames";
import { useHydrated } from "@/shared/lib/useHydrated";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";

const TABS: { to: string; label: string; icon: LucideIcon; end?: boolean }[] = [
  { to: "/", label: "Home", icon: HouseIcon, end: true },
  { to: "/clubs", label: "Clubs", icon: LayoutGridIcon },
  { to: "/calendar", label: "Calendar", icon: CalendarDaysIcon },
  { to: "/community", label: "Community", icon: SparklesIcon },
  { to: "/messages", label: "Messages", icon: MessageCircleIcon },
];

/**
 * Phones only (E34-S03, U-07): the five main places at the thumb, labels always shown, in the top bar's order (PM-1,
 * E59-S10). The current tab is marked by a primary bar on top and full-strength text, not by colour alone.
 */
export function BottomTabs() {
  const unread = useUnreadConversations();
  const waiting = usePendingFriendRequests();
  const community = useCommunitySection();
  const { pathname } = useLocation();
  return (
    <nav aria-label="Main" data-bottom-tabs className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[var(--sa-bottom)] pl-[var(--sa-left)] pr-[var(--sa-right)] sm:hidden">
      <ul className="grid h-(--bottom-tabs-height) grid-cols-5">
        {TABS.map(({ to, label, icon: Icon, end }) => {
          const isCommunity = to === "/community";
          // PM-1: Messages counts unread conversations and friend requests (People opens from Messages on a phone);
          // nothing else has a badge
          const isMessages = to === "/messages";
          const count = isMessages ? unread + waiting : 0;
          const parts = [unread > 0 && unreadConversations(unread), waiting > 0 && friendRequests(waiting)].filter(Boolean);
          // Community is current on /people too: People lives inside it on a phone (E59-S03)
          const isActive = isCommunity ? community.active : end ? pathname === to : pathname === to || pathname.startsWith(`${to}/`);
          return (
            <li key={to}>
              <Link to={isCommunity ? community.to : to} aria-current={isActive ? "page" : undefined}
                    aria-label={count === 0 ? undefined : `${label}, ${parts.join(", ")}`}
                    className={cn(
                      "relative flex h-full flex-col items-center justify-center gap-0.5 text-[11px] leading-4 font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      isActive ? "text-foreground before:absolute before:inset-x-5 before:top-0 before:h-[3px] before:bg-primary" : "text-muted-foreground",
                    )}>
                <Icon aria-hidden="true" className="size-6" strokeWidth={1.75} />
                {label}
                {/* E58-S06 (design review): the shared count badge, duck yellow like the list's; stops at 9+ (PM-1) */}
                <CountBadge count={count} max={9} className="absolute top-1 left-[calc(50%+4px)] ring-2 ring-card" />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const COMMUNITY_KEY = "community-section";

/**
 * The Community tab holds two sections on a phone, People (/people) and Posts (/community) (E59-S03). Like a native tab
 * it goes back to the one I was last in, Posts the first time, and it's marked in both.
 */
function useCommunitySection() {
  const { pathname } = useLocation();
  const active = /^\/(community|people)(\/|$)/.test(pathname) && !pathname.startsWith("/community/reports");
  useEffect(() => {
    if (!active) return;
    try { sessionStorage.setItem(COMMUNITY_KEY, pathname); } catch { /* private mode: always Posts */ }
  }, [active, pathname]);
  let last: string | null = null;
  // Browser storage only after hydration: the server has none, and the link must match its HTML first
  if (useHydrated()) try { last = sessionStorage.getItem(COMMUNITY_KEY); } catch { /* as above */ }
  return { active, to: last && /^\/(community|people)(\/|$)/.test(last) ? last : "/community" };
}
