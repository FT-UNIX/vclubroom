import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { PostLoginRedirect, UserMenu, useMe } from "@/features/auth";
import { OwnershipInvitations } from "@/features/membership";
import { MessagesNavLink } from "@/features/conversations";
import { NotificationBell } from "@/features/notifications";
import { PeopleNavLink } from "@/features/people";
import { MyStatusLive, PresenceHeartbeat } from "@/features/presence";
import { SiteFooter } from "@/features/platform";
import { cn } from "@/shared/lib/utils";
import { RealtimeProvider } from "@/shared/realtime/RealtimeProvider";
// its own module, not the barrel: the chat views and the composer load with their routes (size budget)
import { ChatLayoutProvider } from "@/shared/chat/chatLayout";
import { buttonVariants } from "@/shared/ui/button";
import { BottomTabs } from "./BottomTabs";
import { navLinkClass } from "./navLinkClass";

/**
 * Top bar, page area and footer for every route; logged-in users also get the live connection. While a chat is on screen
 * (E58-S01) the frame is exactly the screen's height, without the footer: only the chat's messages scroll.
 */
export function AppLayout() {
  const { data: me } = useMe();
  const location = useLocation();
  // On the login pages themselves there's no Log in button: it would only link to the page (and be a second primary)
  const onLogin = location.pathname === "/login" || location.pathname.startsWith("/login/");
  const loginLink = `/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
  const announcement = useRouteAnnouncement(location.pathname);

  return (
    <RealtimeProvider enabled={!!me}>
      <ChatLayoutProvider>{(chat) => {
      const tabs = !!me && !chat?.hideTabsOnPhone;
      return (
      <div className={cn("flex flex-col bg-background", chat ? "h-dvh overflow-hidden" : "min-h-svh",
                         tabs && "pb-[calc(var(--bottom-tabs-height)+env(safe-area-inset-bottom))] sm:pb-0")}>
        <PostLoginRedirect />
        {me && <><PresenceHeartbeat /><MyStatusLive /></>}
        <header className="sticky top-0 z-40 shrink-0 border-b bg-background/90 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 sm:gap-2">
            <Link to="/" aria-label="Clubroom, home" className="mr-1 flex shrink-0 items-center gap-2 font-semibold sm:mr-4">
              <img src="/logo.svg" alt="" className="size-8 rounded-[6px] [image-rendering:pixelated] dark:ring-1 dark:ring-input" />
              <span className="font-display text-2xl leading-none font-normal">Clubroom</span>
            </Link>
            {me ? (
              // Laptops and tablets: the six main places in the top bar (People since E59-S03). Phones use the bottom tabs instead.
              <nav className="hidden items-center gap-1 sm:flex" aria-label="Main">
                <NavLink to="/" end className={navLinkClass}>Home</NavLink>
                <NavLink to="/clubs" className={navLinkClass}>Clubs</NavLink>
                <NavLink to="/community" className={navLinkClass}>Community</NavLink>
                <PeopleNavLink className={navLinkClass} />
                <NavLink to="/calendar" className={navLinkClass}>Calendar</NavLink>
                <MessagesNavLink className={navLinkClass} />
              </nav>
            ) : (
              <nav className="flex items-center" aria-label="Main">
                <NavLink to="/clubs" className={navLinkClass}>Clubs</NavLink>
              </nav>
            )}
            <div className="ml-auto flex items-center gap-1">
              {me ? (
                <>
                  <NotificationBell />
                  <UserMenu me={me} />
                </>
              ) : (
                !onLogin && <Link to={loginLink} className={buttonVariants({ size: "sm" })}>Log in</Link>
              )}
            </div>
          </div>
        </header>
        {/* A single-page app doesn't load pages: screen readers hear the new page's title instead (WCAG 4.1.3). */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
        <main className={cn("mx-auto w-full max-w-6xl flex-1 px-4", chat ? "flex min-h-0 flex-col sm:py-3" : "py-8")}>
          {me && <OwnershipInvitations />}
          <Outlet />
        </main>
        {!chat && <SiteFooter />}
        {/* Phones, in a conversation: it takes the whole screen (the mockup), so no tab bar, and toasts sit at the bottom */}
        {tabs && <BottomTabs />}
      </div>
      );
      }}</ChatLayoutProvider>
    </RealtimeProvider>
  );
}


/** The page title after each navigation (not the first page): pages set it as they render (usePageTitle). */
function useRouteAnnouncement(pathname: string) {
  const [announcement, setAnnouncement] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const id = setTimeout(() => setAnnouncement(document.title), 300);   // after a page's data names it
    return () => clearTimeout(id);
  }, [pathname]);
  return announcement;
}
