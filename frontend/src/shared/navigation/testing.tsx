import { act, render, type RenderOptions } from "@testing-library/react";
import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { createMemoryRouter, Outlet as RouterOutlet, RouterProvider, type RouteObject } from "react-router";
import type { Location } from "./contract";

/*
 * How tests put a component on a page (E43-S02), whichever app runs it: here on React Router for the SPA; the Next.js
 * app gets a file with the same exports. Tests never set up a router themselves, so the area moves don't rewrite them.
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
}

/** A handle on the test's router: where it is now, and going somewhere else as a link would. */
export interface TestRouterHandle {
  location: () => Location;
  navigate: (to: string) => Promise<void>;
}

const Page = createContext<ReactNode>(null);
function CurrentPage() {
  return <>{useContext(Page)}</>;
}

function createRouter({ url = "/", path = "*", routes = {}, outletContext }: RouterOptions) {
  // The page reads its element from context, so a test's rerender() with new children shows them
  const page: RouteObject = outletContext === undefined
    ? { path, element: <CurrentPage /> }
    : { element: <RouterOutlet context={outletContext} />, children: [{ path, element: <CurrentPage /> }] };
  return createMemoryRouter([page, ...Object.entries(routes).map(([pattern, element]) => ({ path: pattern, element }))],
                            { initialEntries: [url] });
}

function handleOf(router: ReturnType<typeof createRouter>): TestRouterHandle {
  return {
    location: () => {
      const { pathname, search, hash } = router.state.location;
      return { pathname, search, hash };
    },
    // Started, not awaited: a navigation that useLeaveGuard blocks only ends when the person answers
    navigate: (to) => act(async () => { void router.navigate(to); }),
  };
}

/** Puts `children` on a page at `url`. Pass `onReady` to get a handle on the router. */
export function TestRouter({ children, onReady, ...options }: RouterOptions & { children?: ReactNode; onReady?: (router: TestRouterHandle) => void }) {
  const [router] = useState(() => createRouter(options));
  // After commit: a page that suspends on its first render makes React drop that render's state, router included
  const ready = useRef(onReady);
  useLayoutEffect(() => { ready.current?.(handleOf(router)); }, [router]);
  return <Page.Provider value={children}><RouterProvider router={router} /></Page.Provider>;
}

/** render() with the component on a page, returning the router's handle too. */
export function renderWithRouter(ui: ReactNode, options: RouterOptions = {}, renderOptions?: Omit<RenderOptions, "queries">) {
  let handle: TestRouterHandle | undefined;
  const result = render(<TestRouter {...options} onReady={(router) => { handle = router; }}>{ui}</TestRouter>, renderOptions);
  return { ...result, ...handle! };
}
