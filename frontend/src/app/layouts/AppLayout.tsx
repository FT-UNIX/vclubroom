import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "@/shared/navigation";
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
import { NavigationProgress } from "@/shared/ui/NavigationProgress";
import { BottomTabs } from "./BottomTabs";
import { MoreNav } from "./MoreNav";
import { navLinkClass } from "./navLinkClass";
import { recordPath } from "@/shared/lib/previousPath";

/**
 * Top bar, page area and footer for every route; logged-in users also get the live connection. While a chat is on screen
 * (E58-S01) the frame is exactly the screen's height, without the footer: only the chat's messages scroll.
 */
export function AppLayout() {
  const { data: me } = useMe();
  const location = useLocation();
  recordPath(location.pathname);                    // PM-5: People's back knows whether it came from Messages
  // On the login pages themselves there's no Log in button: it would only link to the page (and be a second primary)
  const onLogin = location.pathname === "/login" || location.pathname.startsWith("/login/");
  const loginLink = `/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
  const announcement = useRouteAnnouncement(location.pathname);

  return (
    <RealtimeProvider enabled={!!me}>
      <ChatLayoutProvider>{(chat) => {
      const tabs = !!me && !chat?.hideTabsOnPhone;
      return (
      // TL-07/09 (#1089): a short screen can't hold a chat in one fixed frame (top bar, headers, composer); there the
      // frame grows with it and the page scrolls, so the composer is always reachable
      <div className={cn("flex flex-col bg-background", chat
        ? "h-[var(--vv-height,100dvh)] overflow-hidden short:h-auto short:min-h-[var(--vv-height,100dvh)] short:overflow-visible" : "min-h-svh",
                         tabs && "pb-[calc(var(--bottom-tabs-height)+var(--sa-bottom))] sm:pb-0")}>
        {/* E57-S08: the first thing Tab reaches, past the top bar to the page */}
        <a href="#main" className="fixed top-[calc(var(--sa-top,0px)+0.5rem)] left-[max(1rem,var(--sa-left,0px))] z-50 -translate-y-[calc(100%+var(--sa-top,0px)+1rem)] rounded-md border bg-card px-3 py-2 text-sm font-medium shadow-md outline-none transition-transform focus:translate-y-0 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none">
          Skip to content
        </a>
        <PostLoginRedirect />
        {me && <><PresenceHeartbeat /><MyStatusLive /></>}
        {/* SA-2: the bar grows under the notch, its content stays below it and inside the sides */}
        {/* TL-03/04 (#1089): on a short screen it scrolls away instead of keeping a third of the height */}
        <header className="sticky top-0 z-40 shrink-0 border-b bg-background/90 pt-[var(--sa-top)] backdrop-blur short:static">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-1 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] sm:gap-2">
            <Link to="/" aria-label="Clubroom, home" className="mr-1 flex shrink-0 items-center gap-2 font-semibold sm:mr-4">
              <img src="/logo.svg" alt="" className="size-8 [image-rendering:pixelated]" />
              {/* TL-01 (#1089): from sm to lg the logo alone, so the bell and the account menu stay on screen */}
              <span className="font-display text-2xl leading-none font-normal sm:max-lg:sr-only">Clubroom</span>
            </Link>
            {me ? (
              // Laptops and tablets: the six main places in the top bar, mine | other people (PM-1, E59-S10). Phones use
              // the bottom tabs instead. The divider is decoration: the nav stays six links.
              <nav className="hidden items-center gap-1 sm:flex" aria-label="Main">
                <NavLink to="/" end className={navLinkClass}>Home</NavLink>
                <NavLink to="/clubs" className={navLinkClass}>Clubs</NavLink>
                <NavLink to="/calendar" className={navLinkClass}>Calendar</NavLink>
                <span aria-hidden="true" data-nav-divider className="mx-2 h-5 w-px shrink-0 bg-border" />
                {/* TL-01 (#1089): below lg these three are in More. Hidden, not unmounted: Messages keeps the
                    conversations' live connection. */}
                <span className="hidden lg:contents">
                  <NavLink to="/community" className={navLinkClass}>Community</NavLink>
                  <MessagesNavLink className={navLinkClass} />
                  <PeopleNavLink className={navLinkClass} />
                </span>
                <span className="lg:hidden"><MoreNav /></span>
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
                // Outline: the page's own action (Join, Browse clubs…) is the one primary in view
                !onLogin && <Link to={loginLink} className={buttonVariants({ variant: "outline", size: "sm" })}>Log in</Link>
              )}
            </div>
          </div>
          <NavigationProgress />
        </header>
        {/* A single-page app doesn't load pages: screen readers hear the new page's title instead (WCAG 4.1.3). */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
        <main id="main" tabIndex={-1} className={cn("outline-none", "mx-auto w-full max-w-6xl flex-1 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))]", chat ? "flex min-h-0 flex-col sm:py-3" : "py-8")}>
          {/* PW-B (#1074): never inside a chat, where it took the messages' room */}
          {me && !chat && <OwnershipInvitations />}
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
