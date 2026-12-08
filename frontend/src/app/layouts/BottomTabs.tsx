import { CalendarDaysIcon, HouseIcon, LayoutGridIcon, type LucideIcon, MessageCircleIcon, SparklesIcon } from "lucide-react";
import { NavLink } from "react-router";
import { useUnreadMessages } from "@/features/conversations";
import { cn } from "@/shared/lib/utils";

const TABS: { to: string; label: string; icon: LucideIcon; end?: boolean }[] = [
  { to: "/", label: "Home", icon: HouseIcon, end: true },
  { to: "/clubs", label: "Clubs", icon: LayoutGridIcon },
  { to: "/community", label: "Community", icon: SparklesIcon },
  { to: "/calendar", label: "Calendar", icon: CalendarDaysIcon },
  { to: "/messages", label: "Messages", icon: MessageCircleIcon },
];

/**
 * Phones only (E34-S03, U-07): the five main places at the thumb, labels always shown. The current tab is marked by
 * a primary bar on top and full-strength text, not by colour alone.
 */
export function BottomTabs() {
  const unread = useUnreadMessages();
  return (
    <nav aria-label="Main" data-bottom-tabs className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[env(safe-area-inset-bottom)] sm:hidden">
      <ul className="grid h-(--bottom-tabs-height) grid-cols-5">
        {TABS.map(({ to, label, icon: Icon, end }) => {
          const count = to === "/messages" ? unread : 0;
          return (
            <li key={to}>
              <NavLink to={to} end={end}
                       aria-label={count > 0 ? `${label}, ${count} unread` : undefined}
                       className={({ isActive }) => cn(
                         "relative flex h-full flex-col items-center justify-center gap-0.5 text-[11px] leading-4 font-semibold outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                         isActive ? "text-foreground before:absolute before:inset-x-5 before:top-0 before:h-[3px] before:bg-primary" : "text-muted-foreground",
                       )}>
                <Icon aria-hidden="true" className="size-6" strokeWidth={1.75} />
                {label}
                {count > 0 && (
                  <span aria-hidden="true" className="absolute top-1.5 left-[calc(50%+4px)] min-w-4 rounded-sm bg-destructive px-1 text-center text-[10px] leading-4 font-bold text-white">
                    {count >= 100 ? "99+" : count}
                  </span>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
