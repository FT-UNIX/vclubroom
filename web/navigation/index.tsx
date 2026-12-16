"use client";
import NextLink from "next/link";
import { layersLeaveByNavigation } from "@/shared/ui/backLayer";
import { registerDirtyCheck } from "@/shared/lib/unsaved";
import { OFFLINE_TEXT } from "@/shared/api/errors";
import { toast } from "sonner";
import { useParams as useNextParams, usePathname, useRouter, useSearchParams as useNextSearchParams } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import type { LeaveGuard, LinkProps, Location, NavigateFn, NavigateOptions, NavLinkProps, SetSearchParams } from "@/shared/navigation/contract";

/*
 * The Next.js app's navigation, on next/navigation (E43-S02, plan D6). Same exports as the SPA's
 * frontend/src/shared/navigation/index.tsx: features import "@/shared/navigation" and get this file here (the alias in
 * next.config.ts and tsconfig.json). The contract is frontend/src/shared/navigation/contract.ts.
 */

export type { LeaveGuard, LinkProps, Location, NavigateFn, NavigateOptions, NavLinkProps, NavState, SearchParamsInit, SetSearchParams } from "@/shared/navigation/contract";

// --- Leave guards: in-app navigations (links, useNavigate, search params) ask them first --------------------------
type When = (next?: Location) => boolean;
const guards = new Set<{ when: () => When; hold: (go: () => void) => void }>();

/** Where `to` leads from `base` (the current URL in the app; the test router's own in tests). */
export function locate(to: string, base: string): Location {
  const url = new URL(to, base);
  return { pathname: url.pathname, search: url.search, hash: url.hash };
}

/** Runs `go` unless a leave guard holds it, in which case that guard asks and runs it on proceed. True when held. */
export function guarded(next: Location, go: () => void): boolean {
  for (const guard of guards) {
    if (guard.when()(next)) { guard.hold(go); return true; }
  }
  go();
  return false;
}

// --- Navigations in progress (E57-S08: the loading bar) -----------------------------------------------------------
// The App Router runs a navigation as a React transition: started inside this one, its isPending stays true until the
// new page has rendered, which is what useNavigationPending() reports.
// P1699-1: it also keeps where the latest one was going, so a slow one can be tried again there.
type Target = { to: string; replace?: boolean };
const Pending = createContext<{ pending: boolean; start: (go: () => void, target?: Target) => void; target: () => Target | null }>(
  { pending: false, start: (go) => go(), target: () => null });

/** Around the app (web/app/shell.tsx), so links and useNavigate share one transition. */
/** Next.js announces each page change itself (its route announcer), so the shell doesn't do it twice (#1183, AX-7). */
export const routerAnnounces = true;

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [pending, startTransition] = useTransition();
  const target = useRef<Target | null>(null);
  const value = useMemo(() => ({
    pending,
    start: (go: () => void, next?: Target) => { target.current = next ?? null; startTransition(go); },
    target: () => target.current,
  }), [pending]);
  return <Pending.Provider value={value}>{children}</Pending.Provider>;
}

/** Whether a page is on its way (the SPA's says the same from React Router). */
export function useNavigationPending(): boolean {
  return useContext(Pending).pending;
}

/** P1699-1: goes again to the page on its way (not the one being left), or nothing when no page is on its way. */
export function useNavigationRetry(): (() => void) | undefined {
  const { pending, target } = useContext(Pending);
  const go = useGo();
  return useMemo(() => {
    if (!pending) return undefined;
    return () => { const next = target(); if (next) go(next.to, next.replace); else window.location.reload(); };
  }, [pending, target, go]);
}

// --- Offline (ON-1, #1779) ----------------------------------------------------------------------------------------
// Offline, the App Router can't fetch the next page and falls back to a full browser navigation: the browser's own
// offline page replaced the app, and anything typed in it. So offline, a navigation only changes the address (the
// router follows history.pushState) and the page area says "You're offline." under the app's header and nav
// (web/app/shell.tsx); back online, it goes there for real.
let offlineTo: string | null = null;
const offlineListeners = new Set<() => void>();
function setOfflineTo(next: string | null) {
  if (offlineTo === next) return;
  offlineTo = next;
  offlineListeners.forEach((listener) => listener());
}
const subscribeOffline = (listener: () => void) => {
  offlineListeners.add(listener);
  const back = () => setOfflineTo(null);                     // Back or Forward: the router takes it from there
  window.addEventListener("popstate", back);
  return () => { offlineListeners.delete(listener); window.removeEventListener("popstate", back); };
};

/** Where a navigation made offline is waiting to go, and the way to go there once the connection is back. */
export function useOfflineNavigation(): { to: string | null; retry: () => void } {
  const to = useSyncExternalStore(subscribeOffline, () => offlineTo, () => null);
  const router = useRouter();
  const { start } = useContext(Pending);
  const retry = useCallback(() => {
    if (!offlineTo || navigator.onLine === false) return;     // still offline: the page stays as it is
    const next = offlineTo;
    setOfflineTo(null);
    start(() => router.replace(next), { to: next, replace: true });
  }, [router, start]);
  return { to, retry };
}

function useGo() {
  const router = useRouter();
  const { start } = useContext(Pending);
  return useCallback((to: string, replace?: boolean) => {
    if (navigator.onLine === false) {                         // ON-1: the address changes, the page says offline
      window.history[replace ? "replaceState" : "pushState"](null, "", to);
      setOfflineTo(to);
      return;
    }
    setOfflineTo(null);
    start(() => { if (replace) router.replace(to); else router.push(to); }, { to, replace });
  }, [router, start]);
}

// --- Links ---------------------------------------------------------------------------------------------------------
export function Link({ to, replace, onClick, ...rest }: LinkProps) {
  const go = useGo();
  return (
    <NextLink href={to} replace={replace} {...rest}
      // next/link's own client navigation, made inside the shared transition (a new tab or a modified click isn't one)
      onNavigate={(event) => { event.preventDefault(); layersLeaveByNavigation(); go(to, replace); }}   // #1867
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !guards.size || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey
            || event.altKey || rest.target === "_blank") return;
        // Not held: the link navigates as usual. Held: the guard asks, and navigates on proceed.
        let held = false;
        held = guarded(locate(to, window.location.href), () => { if (held) { layersLeaveByNavigation(); go(to, replace); } });
        if (held) event.preventDefault();
      }} />
  );
}

/** A link that knows when its page is the current one: aria-current="page", and `isActive` for its class or children. */
export function NavLink({ to, end, className, style, children, ...rest }: NavLinkProps) {
  const pathname = usePathname() ?? "/";
  const target = to.split(/[?#]/)[0] || pathname;
  // As React Router's NavLink: the path itself, or a path under it unless `end`; "/" only matches itself.
  const isActive = pathname === target || (!end && target !== "/" && pathname.startsWith(target.endsWith("/") ? target : `${target}/`));
  const state = { isActive };
  return (
    <Link to={to} aria-current={isActive ? "page" : undefined} {...rest}
          className={typeof className === "function" ? className(state) : className}
          style={typeof style === "function" ? style(state) : style}>
      {typeof children === "function" ? children(state) : children}
    </Link>
  );
}

// --- Navigating ----------------------------------------------------------------------------------------------------
export function useNavigate(): NavigateFn {
  const go = useGo();
  return useCallback((to, options) => {
    // #1867: only once it goes ahead do the open layers end by it
    guarded(locate(to, window.location.href), () => { layersLeaveByNavigation(); go(to, options?.replace); });
  }, [go]);
}

/** Goes to `to` as soon as it renders (a redirect). */
export function Navigate({ to, replace }: { to: string } & NavigateOptions) {
  const navigate = useNavigate();
  useEffect(() => { navigate(to, { replace }); }, [navigate, to, replace]);
  return null;
}

// --- Where we are --------------------------------------------------------------------------------------------------
const subscribeHash = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};

export function useLocation(): Location {
  const pathname = usePathname() ?? "/";
  const params = useNextSearchParams();
  const query = params?.toString() ?? "";
  // Read on every render too, so a client navigation to "/x#y" (no hashchange event) shows its hash
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  return useMemo(() => ({ pathname, search: query ? `?${query}` : "", hash }), [pathname, query, hash]);
}

export function useParams<T extends Record<string, string | undefined> = Record<string, string | undefined>>(): Readonly<Partial<T>> {
  const params = useNextParams();
  return useMemo(() => Object.fromEntries(Object.entries(params ?? {})
    .map(([name, value]) => [name, Array.isArray(value) ? value.join("/") : value])) as Partial<T>, [params]);
}

export function useSearchParams(): [URLSearchParams, SetSearchParams] {
  const params = useNextSearchParams();
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const current = useMemo(() => new URLSearchParams(params?.toString()), [params]);
  const set = useCallback<SetSearchParams>((next, options) => {
    const value = typeof next === "function" ? next(new URLSearchParams(current)) : next;
    const query = new URLSearchParams(value).toString();
    const to = `${pathname}${query ? `?${query}` : ""}`;
    // ON-1 (#1779): offline, a tab or filter would fall back to a full browser navigation; the view stays as it is
    if (navigator.onLine === false) { toast.error(OFFLINE_TEXT); return; }
    // A filter or a tab: the page stays where it was scrolled, as with React Router
    guarded(locate(to, window.location.href), () => { if (options?.replace) router.replace(to, { scroll: false }); else router.push(to, { scroll: false }); });
  }, [current, pathname, router]);
  return [current, set];
}

// --- Layouts -------------------------------------------------------------------------------------------------------
const OutletPage = createContext<ReactNode>(null);
const OutletData = createContext<unknown>(undefined);

/**
 * For web/'s route files: a Next layout renders `<OutletProvider outlet={children}><ClubLayout /></OutletProvider>`,
 * and ClubLayout's <Outlet /> shows the page. Not part of the contract: features never need it.
 */
export function OutletProvider({ outlet, children }: { outlet: ReactNode; children: ReactNode }) {
  return <OutletPage.Provider value={outlet}>{children}</OutletPage.Provider>;
}

/** Where a layout shows its page, with what the page reads through useOutletContext. */
export function Outlet({ context }: { context?: unknown }) {
  return <OutletData.Provider value={context}>{useContext(OutletPage)}</OutletData.Provider>;
}

export function useOutletContext<T>(): T {
  return useContext(OutletData) as T;
}

/**
 * Asks before leaving while `when` says so: in the app (blocked, then proceed or stay) and on closing or reloading the
 * tab (the browser's own prompt). `when` gets where the person is going, or nothing when the tab is closing. The
 * browser's Back button isn't held: the App Router can't stop it, so only the tab-close prompt covers leaving that way.
 */
export function useLeaveGuard(when: When): LeaveGuard {
  const latest = useRef(when);
  useEffect(() => { latest.current = when; });
  const [held, setHeld] = useState<(() => void) | null>(null);
  useEffect(() => {
    const guard = { when: () => latest.current, hold: (go: () => void) => setHeld(() => go) };
    guards.add(guard);
    const warn = (event: BeforeUnloadEvent) => { if (latest.current()) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    const unregister = registerDirtyCheck(() => !!latest.current());   // EF-1c: the session-ended banner knows too
    return () => { guards.delete(guard); window.removeEventListener("beforeunload", warn); unregister(); };
  }, []);
  return {
    blocked: held !== null,
    proceed: () => { setHeld(null); held?.(); },
    stay: () => setHeld(null),
  };
}
