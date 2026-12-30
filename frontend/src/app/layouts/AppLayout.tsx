import { useEffect, useRef, useState } from "react";
import { OfflineBanner } from "@/shared/ui/OfflineBanner";
import { Link, NavLink, Outlet, routerAnnounces, useLocation } from "@/shared/navigation";
import { ConfirmIdentityDialog, LogoutFailedBanner, PostLoginRedirect, SessionEndBanner, SessionEndedBanner, SessionWatch, SettleKeptForms, TroubleBar, UserMenu, useWhoAmI } from "@/features/auth";
import { OwnershipInvitations } from "@/features/membership";
import { MessagesNavLink } from "@/features/conversations";
import { NotificationBell, PushBridge } from "@/features/notifications";
import { PeopleNavLink } from "@/features/people";
import { MyStatusLive, PresenceHeartbeat } from "@/features/presence";
import { SiteFooter } from "@/features/platform";
import { cn } from "@/shared/lib/utils";
import { useSessionEnded } from "@/shared/lib/sessionEnded";
import { RealtimeProvider } from "@/shared/realtime/RealtimeProvider";
// its own module, not the barrel: the chat views and the composer load with their routes (size budget)
import { ChatLayoutProvider } from "@/shared/chat/chatLayout";
import { buttonVariants } from "@/shared/ui/button";
import { NavigationProgress } from "@/shared/ui/NavigationProgress";
import { BottomTabs } from "./BottomTabs";
import { navLinkClass } from "./navLinkClass";
import { recordPath } from "@/shared/lib/previousPath";
import { UpdateBar } from "@/shared/ui/UpdateBar";
import { useChatSkips } from "@/shared/chat/chatSkips";
import { afterPageSettles } from "@/shared/lib/afterPageSettles";
import { ReconnectingStrip } from "@/shared/realtime/ReconnectingStrip";

/**
 * Top bar, page area and footer for every route; logged-in users also get the live connection. While a chat is on screen
 * (E58-S01) the frame is exactly the screen's height, without the footer: only the chat's messages scroll.
 */
export function AppLayout() {
  const skips = useChatSkips();
  // VS-9 (#1758): Tab never lands under the tab bar or the composer. Started once the page has settled (the size
  // budget); until then a first Tab falls back to the scroll padding
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    const cancel = afterPageSettles(() => {
      void import("@/shared/lib/focusInView").then(({ keepFocusInView }) => { if (!gone) stop = keepFocusInView(); }, () => {});
    });
    return () => { gone = true; cancel(); stop?.(); };
  }, []);
  const { me, state } = useWhoAmI();             // EF-1 (#1136): a deploy keeps the last known person
  // U-293 A (#1436): once the session ended, nothing live: the socket closes, and no private count or prompt asks again
  const ended = useSessionEnded();
  // #1744: nor while a new password must be chosen first: the gate is all there is, and the socket would be refused
  const live = !!me && !ended && !me.passwordChangeRequired;
  const location = useLocation();
  recordPath(location.pathname);                    // PM-5: People's back knows whether it came from Messages
  // On the login pages themselves there's no Log in button: it would only link to the page (and be a second primary)
  const onLogin = location.pathname === "/login" || location.pathname.startsWith("/login/");
  const loginLink = `/login?returnTo=${encodeURIComponent(location.pathname + location.search + location.hash)}`;   // LO-1
  const announcement = useRouteAnnouncement(location.pathname);

  return (
    <RealtimeProvider enabled={live}>
      <ChatLayoutProvider>{(chat) => {
      const tabs = !!me && !chat?.hideTabsOnPhone;
      return (
      // TL-07/09 (#1089): a short screen can't hold a chat in one fixed frame (top bar, headers, composer); there the
      // frame grows with it and the page scrolls, so the composer is always reachable
      // NS-1 (#1728): data-app-frame and data-app-main let theme.css give a chat its frame before React knows of it
      <div data-app-frame="" className={cn("flex flex-col bg-background", chat
        ? "h-[var(--vv-height,100dvh)] overflow-hidden short:h-auto short:min-h-[var(--vv-height,100dvh)] short:overflow-visible" : "min-h-svh",
                         tabs && "pb-[calc(var(--bottom-tabs-height)+var(--sa-bottom))] lg:pb-0")}>
        {/* E57-S08: the first thing Tab reaches, past the top bar to the page */}
        {/* KB-1 (#1646): on a chat page, its own skips come first, in the same place and look */}
        {skips?.composer && <a href="#main" className={SKIP_LINK} onClick={(event) => { event.preventDefault(); skips.composer?.(); }}>Skip to the message box</a>}
        {skips && <a href="#main" className={SKIP_LINK} onClick={(event) => { event.preventDefault(); skips.newest(); }}>Skip to the newest message</a>}
        <a href="#main" className={SKIP_LINK}>
          Skip to content
        </a>
        <PostLoginRedirect />
        {live && <><PresenceHeartbeat /><MyStatusLive /></>}
        {me && <><PushBridge /><SessionWatch /><ConfirmIdentityDialog /></>}
        {/* SA-2: the bar grows under the notch, its content stays below it and inside the sides */}
        {/* TL-03/04 (#1089): on a short screen it scrolls away instead of keeping a third of the height */}
        <header className="sticky top-0 z-40 shrink-0 border-b bg-background/90 pt-[var(--sa-top)] backdrop-blur short:static">
          {/* LT-1 (#1684, WCAG 1.4.10): at large text the bar wraps instead of pushing the bell and the account off screen */}
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-1 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] sm:gap-2 large-text:h-auto large-text:min-h-14 large-text:flex-wrap large-text:py-1">
            <Link to="/" aria-label="Clubroom, home" className="mr-1 flex shrink-0 items-center gap-2 font-semibold pointer-coarse:min-h-11 sm:mr-4">
              <img src="/logo.svg" alt="" className="size-8 [image-rendering:pixelated]" />
              {/* the link's name says Clubroom; at large text the word gives its room to the bell and the account */}
              <span className="font-display text-2xl leading-none font-normal large-text:hidden">Clubroom</span>
            </Link>
            {me ? (
              // U-151 A (TZ-1): from 1024 px the six main places in the top bar, mine | other people (PM-1, E59-S10); below
              // that the bottom tabs, and the top bar is the logo, the bell and the account. The divider is decoration.
              // Hidden, not unmounted: Messages keeps the conversations' live connection.
              <nav className="hidden items-center gap-1 lg:flex large-text:flex-wrap" aria-label="Main">
                <NavLink to="/" end className={navLinkClass}>Home</NavLink>
                <ClubsNavLink />
                <NavLink to="/calendar" className={navLinkClass}>Calendar</NavLink>
                <span aria-hidden="true" data-nav-divider className="mx-2 h-5 w-px shrink-0 bg-border" />
                <NavLink to="/community" className={navLinkClass}>Community</NavLink>
                <MessagesNavLink className={navLinkClass} live={live} />
                <PeopleNavLink className={navLinkClass} live={live} />
              </nav>
            ) : (
              <nav className="flex min-w-0 items-center" aria-label="Main">
                <ClubsNavLink />
              </nav>
            )}
            {/* #1814 (LY-5): on touch the account's 44 px box reaches 6 px past its 32 px picture, so 8 px keeps it off the bell;
                the gap follows the box (any-pointer), a touch laptop too */}
            <div className="ml-auto flex items-center gap-1 any-pointer-coarse:gap-2">
              {/* LT-4 (#1684): once the session ended, no account (or its Online dot): the banner's Log in is the way on */}
              {me && ended ? null : me ? (
                <>
                  {live && <NotificationBell />}
                  <UserMenu me={me} />
                </>
              ) : state === "unknown" ? (
                // #1855 (CLS, design call): until we know who's here, the bell and the account at their own size, empty,
                // so nothing slides when they arrive
                <span aria-hidden="true" className="flex items-center gap-1 any-pointer-coarse:gap-2">
                  <span className="inline-flex size-8 pointer-coarse:size-11" />
                  <span className="size-8 rounded-full bg-muted" />
                </span>
              ) : (
                // Outline: the page's own action (Join, Browse clubs…) is the one primary in view
                !onLogin && <Link to={loginLink} className={buttonVariants({ variant: "outline", size: "sm" })}>Log in</Link>
              )}
            </div>
          </div>
          <NavigationProgress />
        </header>
        {/* HP-1 (#1628, LY-8): the app banners share one slot under the top bar; only the highest shows (AppBanner) */}
        <OfflineBanner />
        <LogoutFailedBanner />
        <TroubleBar />
        {me && <ReconnectingStrip />}{/* PD-1 (#1358) */}
        {/* AN-1 (#1236): the day before carried-over logins end */}
        <SessionEndBanner />
        <UpdateBar />
        {/* A single-page app doesn't load pages: screen readers hear the new page's title instead (WCAG 4.1.3). */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
        {/* #1855 (CLS, design call): a page is at least a screen tall less the top bar, so the footer starts below the
            first screen and never moves in view while the page loads */}
        <main id="main" data-app-main="" tabIndex={-1} className={cn("outline-hidden", "mx-auto w-full max-w-6xl flex-1 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))]",
          !chat && "min-h-[calc(100dvh-var(--header-offset))]", chat ? "flex min-h-0 flex-col sm:py-3" : "py-8")}>
          <SessionEndedBanner />
          <SettleKeptForms />
          {/* Home places them among its cards (LY-8, #1208); every other page shows them on top. PW-B (#1074): never
              inside a chat, where it took the messages' room */}
          {live && location.pathname !== "/" && !chat && <OwnershipInvitations />}
          <Outlet />
        </main>
        {!chat && <div data-site-footer="" className="contents"><SiteFooter /></div>}
        {/* Phones, in a conversation: it takes the whole screen (the mockup), so no tab bar, and toasts sit at the bottom */}
        {tabs && <BottomTabs live={live} />}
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
    if (routerAnnounces) return;                 // Next.js says it itself: one announcement per page (#1183)
    if (first.current) {
      first.current = false;
      return;
    }
    const id = setTimeout(() => setAnnouncement(document.title), 300);   // after a page's data names it
    return () => clearTimeout(id);
  }, [pathname]);
  return announcement;
}

/** E57-S08: hidden above the screen until focused, then just below the notch. */
// #1812 (LY-5): 44 px tall on touch, like every target on a phone
const SKIP_LINK = "fixed inline-flex items-center pointer-coarse:min-h-11 top-[calc(var(--sa-top,0px)+0.5rem)] left-[max(1rem,var(--sa-left,0px))] z-50 -translate-y-[calc(100%+var(--sa-top,0px)+1rem)] rounded-md border bg-card px-3 py-2 text-sm font-medium shadow-md outline-hidden transition-transform focus:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none";

/** CB-3 (shared-patterns "Which tab is current"): Clubs stays current on the directory and on every club's pages. */
function ClubsNavLink() {
  const { pathname } = useLocation();
  const current = pathname === "/clubs" || pathname.startsWith("/clubs/") || pathname.startsWith("/c/");
  // #1812 (LY-5): 44 px tall on touch (not HIT_AREA_44: its ::after is the current tab's underline here, MK-1)
  return <Link to="/clubs" aria-current={current ? "page" : undefined}
               className={cn(navLinkClass({ isActive: current }), "pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center")}>Clubs</Link>;
}
