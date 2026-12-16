import { CalendarDaysIcon, HouseIcon, LayoutGridIcon, type LucideIcon, MessageCircleIcon, SparklesIcon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "@/shared/navigation";
import { useUnreadConversations } from "@/features/conversations";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { friendRequests, unreadConversations } from "@/shared/lib/countNames";
import { notePeopleMoved } from "@/shared/lib/peopleMovedHint";
import { cn } from "@/shared/lib/utils";
import { CURRENT_TAB_TOP } from "@/shared/ui/currentMark";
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
export function BottomTabs({ live = true }: { live?: boolean }) {
  // U-293 A (#1436): no private count once the session ended
  const unread = useUnreadConversations(live);
  const waiting = usePendingFriendRequests(live);
  const { pathname } = useLocation();
  useEffect(() => notePeopleMoved(), []);           // PM-7: a stored "last section = People" becomes Community's hint
  const row = useRef<HTMLUListElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const tight = useLabelsDontFit(row, ruler);
  return (
    <nav aria-label="Main" data-bottom-tabs className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[var(--sa-bottom)] pl-[var(--sa-left)] pr-[var(--sa-right)] lg:hidden">
      {/* UXM-177: the labels at full size, never shown, so the fit check doesn't depend on whether they're hidden */}
      <span ref={ruler} aria-hidden="true" data-tab-ruler=""
            className="pointer-events-none invisible absolute top-0 left-0 flex text-xs leading-4 font-semibold whitespace-nowrap">
        {TABS.map(({ to, label }) => <span key={to}>{label}</span>)}
      </span>
      <ul ref={row} className="grid h-(--bottom-tabs-height) grid-cols-5">
        {TABS.map(({ to, label, icon: Icon, end }) => {
          const isCommunity = to === "/community";
          // PM-1: Messages counts unread conversations and friend requests (People opens from Messages on a phone);
          // nothing else has a badge
          const isMessages = to === "/messages";
          const count = isMessages ? unread + waiting : 0;
          const parts = [unread > 0 && unreadConversations(unread), waiting > 0 && friendRequests(waiting)].filter(Boolean);
          // Community is the forum only (PM-7); its moderation page is an admin's, not the tab. People opens from
          // Messages on a phone, so Messages is current there (PM-5)
          const isActive = end ? pathname === to
            : (pathname === to || pathname.startsWith(`${to}/`)) && !(isCommunity && pathname.startsWith("/community/reports"))
              || (isMessages && /^\/people(\/|$)/.test(pathname))
              || (to === "/clubs" && pathname.startsWith("/c/"));                // CB-3: a club's pages are in Clubs
          return (
            <li key={to}>
              <Link to={to} aria-current={isActive ? "page" : undefined}
                    aria-label={count === 0 ? undefined : `${label}, ${parts.join(", ")}`}
                    className={cn(
                      // TL-03 (#1089): on a short screen the row is 56 px, icon and label side by side
                      "relative flex h-full flex-col items-center justify-center gap-0.5 text-xs leading-4 font-semibold short:flex-row short:gap-1.5 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      isActive ? CURRENT_TAB_TOP : "text-muted-foreground",                // MK-1: stays in forced colours
                    )}>
                <Icon aria-hidden="true" className={cn("size-6 short:size-5 large-text:size-7", tight && "size-7")} strokeWidth={1.75} />
                {/* UXM-177: labels never wrap; at 150% text they're hidden on screen and stay the links' names */}
                <span className={cn("whitespace-nowrap large-text:sr-only", tight && "sr-only")}>{label}</span>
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

/** Room left in a tab around its label: the tab's own padding and a little air, so a label never touches the edge. */
const LABEL_ROOM_PX = 8;

/**
 * UXM-177 (#1646): whether any label is wider than its fifth of the row. The 24 px root rule (data-large-text) catches
 * the browser's text-size setting; iPhone Safari's aA and browser zoom keep a 16 px root and only make the labels too
 * wide. The labels are measured in an always-rendered, never-shown copy, so hiding the real ones can't change the
 * answer (no loop), and it's read again whenever the row's width changes.
 */
function useLabelsDontFit(row: RefObject<HTMLElement | null>, ruler: RefObject<HTMLElement | null>): boolean {
  const [tight, setTight] = useState(false);
  useEffect(() => {
    const measure = () => {
      const width = row.current?.clientWidth ?? 0;
      const labels = [...(ruler.current?.children ?? [])] as HTMLElement[];
      if (!width || labels.length === 0) return;
      const need = Math.max(...labels.map((label) => label.offsetWidth)) + LABEL_ROOM_PX;
      setTight(need > width / labels.length);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !row.current) return;
    const watch = new ResizeObserver(measure);
    watch.observe(row.current);
    if (ruler.current) watch.observe(ruler.current);                // the labels grow with aA zoom too
    return () => watch.disconnect();
  }, [row, ruler]);
  return tight;
}
