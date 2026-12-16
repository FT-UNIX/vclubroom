import { useCallback, useEffect, useMemo, useRef } from "react";
import { layersLeaveByNavigation } from "@/shared/ui/backLayer";
import { registerDirtyCheck } from "@/shared/lib/unsaved";
import {
  Link as RouterLink, NavLink as RouterNavLink, Navigate as RouterNavigate, Outlet as RouterOutlet, useBlocker,
  useLocation as useRouterLocation, useNavigate as useRouterNavigate, useOutletContext as useRouterOutletContext,
  useNavigation, useParams as useRouterParams, useSearchParams as useRouterSearchParams,
} from "react-router";
import type { LeaveGuard, LinkProps, Location, NavigateFn, NavigateOptions, NavLinkProps, SetSearchParams } from "./contract";

/*
 * The SPA's navigation, on React Router (E43-S02). The Next.js app has its own file with the same exports (web/), so
 * features import from here and work in both. See ./contract.ts for what may be used.
 */

export type { LeaveGuard, LinkProps, Location, NavigateFn, NavigateOptions, NavLinkProps, NavState, SearchParamsInit, SetSearchParams } from "./contract";

/** React Router says nothing when the page changes: the shell announces the new title itself (AppLayout). */
export const routerAnnounces = false;

export function Link(props: LinkProps) {
  // #1867: a link followed from inside a dialog ends it by navigating (see layersLeaveByNavigation)
  return <RouterLink {...props} onClick={(event) => {
    props.onClick?.(event);
    if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) layersLeaveByNavigation();
  }} />;
}

/** A link that knows when its page is the current one: aria-current="page", and `isActive` for its class or children. */
export function NavLink(props: NavLinkProps) {
  return <RouterNavLink {...props} />;
}

/** Goes to `to` as soon as it renders (a redirect). */
export function Navigate({ to, replace }: { to: string } & NavigateOptions) {
  return <RouterNavigate to={to} replace={replace} />;
}

/** Where a layout shows its page, with what the page reads through useOutletContext. */
export function Outlet({ context }: { context?: unknown }) {
  return <RouterOutlet context={context} />;
}

export function useNavigate(): NavigateFn {
  const navigate = useRouterNavigate();
  return useCallback((to, options) => { layersLeaveByNavigation(); void navigate(to, options); }, [navigate]);   // #1867
}

export function useLocation(): Location {
  return useRouterLocation();
}

export function useParams<T extends Record<string, string | undefined> = Record<string, string | undefined>>(): Readonly<Partial<T>> {
  return useRouterParams() as Partial<T>;
}

export function useSearchParams(): [URLSearchParams, SetSearchParams] {
  return useRouterSearchParams();
}

export function useOutletContext<T>(): T {
  return useRouterOutletContext<T>();
}

/**
 * Asks before leaving while `when` says so: in the app (blocked, then proceed or stay) and on closing or reloading the
 * tab (the browser's own prompt). `when` gets where the person is going, or nothing when the tab is closing.
 */
export function useLeaveGuard(when: (next?: Location) => boolean): LeaveGuard {
  const blocker = useBlocker(({ nextLocation }) => when(nextLocation));
  const latest = useRef(when);
  useEffect(() => { latest.current = when; });
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (latest.current()) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    const unregister = registerDirtyCheck(() => latest.current());   // EF-1c: the session-ended banner knows too
    return () => { window.removeEventListener("beforeunload", warn); unregister(); };
  }, []);
  return { blocked: blocker.state === "blocked", proceed: () => blocker.proceed?.(), stay: () => blocker.reset?.() };
}

/** Whether a page is on its way: a route's code or data loading (E57-S08, the loading bar). */
export function useNavigationPending(): boolean {
  return useNavigation().state === "loading";
}

/** P1699-1: goes again to the page on its way (not the one being left), or nothing when no page is on its way. */
export function useNavigationRetry(): (() => void) | undefined {
  const navigation = useNavigation();
  const navigate = useRouterNavigate();
  const to = navigation.state === "loading" ? navigation.location : undefined;
  const href = to ? `${to.pathname}${to.search}${to.hash}` : undefined;
  return useMemo(() => (href ? () => { void navigate(href); } : undefined), [href, navigate]);
}
