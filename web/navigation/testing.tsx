import { act, render, type RenderOptions } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, PathParamsContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Location } from "@/shared/navigation/contract";
import { guarded, locate, Outlet, OutletProvider } from "./index";

/*
 * How tests put a component on a page, in the Next.js app (E43-S02): the same exports as the SPA's
 * frontend/src/shared/navigation/testing.tsx, so a feature's test runs in either app. A small memory router feeds
 * next/navigation's own contexts; web/vitest.config.ts swaps next/link for a plain link that uses it.
 */

export interface RouterOptions {
  /** The URL the test starts on. Default "/". */
  url?: string;
  /** The pattern the component is mounted at, so useParams() works: "/clubs/:slug". Default: any path. */
  path?: string;
  /** Other pages by pattern, to see where navigation went: { "/login": <p>login page</p> }. */
  routes?: Record<string, ReactNode>;
  /** What the component's layout would give it through useOutletContext. */
  outletContext?: unknown;
  /**
   * The layouts every page here sits in, outermost first, each rendering its page with <Outlet />: the club frame,
   * then club settings' tabs (E43 #825). As the app's routes nest them, they hold `routes` too.
   */
  layouts?: ReactNode[];
}

export interface TestRouterHandle {
  location: () => Location;
  navigate: (to: string) => Promise<void>;
}

/** React Router's patterns, as the tests use them: ":name", ":name?" and a trailing "*". Null when it doesn't match. */
export function match(pattern: string, pathname: string): Record<string, string> | null {
  if (pattern === "*") return {};
  const want = pattern.split("/").filter(Boolean);
  const have = pathname.split("/").filter(Boolean);
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const segment = want[i]!;
    if (segment === "*") { params["*"] = have.slice(i).join("/"); return params; }
    const optional = segment.endsWith("?");
    const name = optional ? segment.slice(0, -1) : segment;
    if (have[i] === undefined) { if (optional) continue; return null; }
    if (name.startsWith(":")) params[name.slice(1)] = decodeURIComponent(have[i]!);
    else if (name !== have[i]) return null;
  }
  return have.length <= want.length ? params : null;
}

const BASE = "http://test.invalid";

function showInAddressBar(location: Location) {
  window.history.replaceState(window.history.state, "", location.pathname + location.search + location.hash);
}

/** Puts `children` on a page at `url`. Pass `onReady` to get a handle on the router. */
export function TestRouter({ children, onReady, url = "/", path = "*", routes = {}, outletContext, layouts = [] }:
  RouterOptions & { children?: ReactNode; onReady?: (router: TestRouterHandle) => void }) {
  // The address bar too, as the app router keeps it: useLocation reads the hash from window.location (E43-S07)
  const [href, setHref] = useState(() => { showInAddressBar(locate(url, BASE)); return url; });
  const current = useRef(href);
  useLayoutEffect(() => {
    const before = window.location.pathname + window.location.search + window.location.hash;
    return () => window.history.replaceState(window.history.state, "", before);
  }, []);
  useLayoutEffect(() => { current.current = href; }, [href]);
  const router = useMemo(() => {
    const go = (to: string) => setHref((from) => {
      const next = locate(to, BASE + from);
      showInAddressBar(next);
      current.current = next.pathname + next.search + next.hash;
      return current.current;
    });
    const noop = () => {};
    return { push: go, replace: go, back: noop, forward: noop, refresh: noop, prefetch: noop, hmrRefresh: noop } as unknown as AppRouterInstance;
  }, []);
  const ready = useRef(onReady);
  useLayoutEffect(() => {
    ready.current?.({
      location: () => locate(current.current, BASE),
      // As a link would: the leave guards are asked first
      navigate: (to) => act(async () => { guarded(locate(to, BASE + current.current), () => router.push(to)); }),
    });
  }, [router]);

  const location = locate(href, BASE);
  const search = useMemo(() => new URLSearchParams(location.search), [location.search]);
  // As React Router ranks them: a named pattern beats "*", so other pages win over a component mounted anywhere
  let params = match(path, location.pathname);
  let page: ReactNode = params ? children : null;
  for (const [pattern, element] of Object.entries(routes)) {
    const found = match(pattern, location.pathname);
    if (found && (!params || path === "*")) { params = found; page = element; break; }
  }
  if (page === children && outletContext !== undefined) page = <OutletProvider outlet={children}><Outlet context={outletContext} /></OutletProvider>;
  // Each layout gets what's inside it as its <Outlet />, as the app's layouts do (OutletProvider)
  if (page !== null) page = layouts.reduceRight<ReactNode>((inner, layout) => <OutletProvider outlet={inner}>{layout}</OutletProvider>, page);

  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={search as never}>
          <PathParamsContext.Provider value={params ?? {}}>{page}</PathParamsContext.Provider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

/** render() with the component on a page, returning the router's handle too. */
export function renderWithRouter(ui: ReactNode, options: RouterOptions = {}, renderOptions?: Omit<RenderOptions, "queries">) {
  let handle: TestRouterHandle | undefined;
  const result = render(<TestRouter {...options} onReady={(router) => { handle = router; }}>{ui}</TestRouter>, renderOptions);
  return { ...result, ...handle! };
}
