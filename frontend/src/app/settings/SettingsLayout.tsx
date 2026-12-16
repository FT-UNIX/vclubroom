import { ChevronLeftIcon } from "lucide-react";
import { CURRENT_ROW } from "@/shared/ui/currentMark";
import { BackLink } from "@/shared/ui/BackLink";
import { useEffect } from "react";
import { NavLink, Outlet, useLocation } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { SECTIONS } from "./sections";

/**
 * /settings/* (E34-S05, U-09). Phones: the index is a list, each page has a way back to it. From 768 px (tablets,
 * laptops; TZ-1): the list stays on the left of every page.
 */
export function SettingsLayout() {
  const { pathname, hash } = useLocation();
  const atIndex = pathname.replace(/\/$/, "") === "/settings";
  useEffect(() => {        // /settings/privacy#blocked and the like
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [pathname, hash]);

  if (atIndex) return <Outlet />;
  return (
    // TZ-1 (T-2, U-151 A): two panes from 768 px, the list a little narrower until 1024
    <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10">
      {/* R7F-15: a label, not an h2 ahead of the page's h1 */}
      <nav aria-label="Settings" className="hidden md:block">
        <p aria-hidden="true" className="mb-3 px-3 font-display text-[1.75rem] leading-none font-normal">Settings</p>
        {SECTIONS.map(({ group, items }) => (
          <div key={group} className="mb-4">
            <p className="px-3 pb-1 font-mono text-xs text-muted-foreground">{group.toLowerCase()}</p>
            <ul>
              {items.map(({ path, title, icon: Icon }) => (
                <li key={path}>
                  <NavLink to={`/settings/${path}`}
                           className={({ isActive }) => cn(
                             "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-semibold hover:bg-muted pointer-coarse:min-h-11",
                             isActive ? CURRENT_ROW : "text-muted-foreground",          // UXW-41
                           )}>
                    <Icon aria-hidden="true" className="size-4" />{title}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="min-w-0 max-w-2xl">
        <BackLink to="/settings" className="mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-muted-foreground hover:text-foreground md:hidden">
          <ChevronLeftIcon aria-hidden="true" className="size-4" />Settings
        </BackLink>
        <Outlet />
      </div>
    </div>
  );
}
