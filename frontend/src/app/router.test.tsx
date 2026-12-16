import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ErrorPage } from "./ErrorPage";
import { AppLayout } from "./layouts/AppLayout";
import { routes } from "./router";

// The lazily loaded admin pages fetch data: answer every GET with an empty page (and an empty invitation inbox).
vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(cleanup);

function renderApp(path: string, me: unknown = null) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["me"], me);
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const admin = { id: "u1", login: "admin", displayName: "Administrator", provider: "LOCAL", admin: true };

describe("routes", () => {
  it("renders public pages inside the top bar", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/public/categories" ? [] : { items: [], page: 0, size: 12, totalElements: 0 },
    })) as never);
    renderApp("/clubs");
    expect(await screen.findByRole("heading", { name: "Clubs" }, { timeout: 5000 })).toBeTruthy();   // lazy page
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login?returnTo=%2Fclubs");
  });

  it("shows a friendly 404 for unknown URLs", () => {
    renderApp("/no/such/page");
    expect(screen.getByText("This page isn't available.")).toBeTruthy();
  });

  it("protects user pages", async () => {
    const router = renderApp("/calendar");
    // The calendar page loads lazily: the guard redirects once its route is resolved. On a cold first run Vite
    // transforms the chunk on demand, which can take over a second.
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"), { timeout: 5000 });
    expect(router.state.location.search).toBe("?returnTo=%2Fcalendar");
  });

  it("on the login page, has no Log in button of its own and titles the tab (E63-S01)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: null } as never);
    renderApp("/login");
    expect(await screen.findByText("Log in to Clubroom", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
    await waitFor(() => expect(document.title).toBe("Log in · Clubroom"));
  }, 15_000);                                                     // a cold first run transforms the login chunk on demand

  it("opens the admin console on its first page for admins", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me/ownership-invitations" ? [] : { items: [], page: 0, size: 100, totalElements: 0 },
    })) as never);
    const router = renderApp("/admin", admin);
    // The admin chunk loads lazily; on a cold first run Vite transforms it on demand, which can take over a second.
    // E34-S06: the Overview says what needs an admin; with nothing waiting, that nothing does.
    expect(await screen.findByRole("heading", { name: "Needs you" }, { timeout: 5000 })).toBeTruthy();
    expect(await screen.findByText("Nothing waits for you. All caught up.")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/admin");
  });

  it("keeps the admin pages in the admin console, and old people links working (E34-S06)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/users/{userId}" ? { id: "u7", login: "carla" }
        : path === "/api/me/ownership-invitations" || path === "/api/admin/audit/actions" ? [] : { items: [], page: 0, size: 100, totalElements: 0 },
    })) as never);
    const router = renderApp("/admin/users?user=u7", admin);
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/admin/people?q=carla"), { timeout: 5000 });
    cleanup();
    renderApp("/admin/audit", admin);
    expect(await screen.findByRole("navigation", { name: "Admin" }, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("This page isn't available.")).toBeNull();
  });

  it("sends old feed links to Home and Community (E34-S03)", async () => {
    vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: [] })) as never);
    const member = { ...admin, admin: false };
    const router = renderApp("/feed?tab=community", member);
    await waitFor(() => expect(router.state.location.pathname).toBe("/community"));
    cleanup();
    const again = renderApp("/feed", member);
    await waitFor(() => expect(again.state.location.pathname).toBe("/"));
    expect(again.state.location.hash).toBe("#for-you");
  });

  it("gives members Home and the main tabs, visitors the landing page (E34-S03)", async () => {
    vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: [] })) as never);
    renderApp("/", { ...admin, admin: false });
    expect(await screen.findByRole("heading", { name: /Hey, Administrator/ }, { timeout: 5000 })).toBeTruthy();
    const navs = screen.getAllByRole("navigation", { name: "Main" });
    expect(navs.length).toBe(2);   // top bar (laptops) and bottom tabs (phones)
    for (const label of ["Home", "Clubs", "Community", "Calendar", "Messages"]) {
      expect(screen.getAllByRole("link", { name: label }).length).toBeGreaterThanOrEqual(2);
    }
  });

  it("opens the audit log, apps and community topics inside the admin console", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me/ownership-invitations" || path === "/api/admin/audit/actions" || path === "/api/admin/apps"
        || path === "/api/admin/community/topics" ? [] : { items: [], page: 0, size: 100, totalElements: 0 },
    })) as never);
    for (const page of ["/admin/audit", "/admin/apps", "/admin/community"]) {
      renderApp(page, admin);
      expect(await screen.findByRole("navigation", { name: "Admin" }, { timeout: 5000 })).toBeTruthy();
      expect(screen.queryByText("This page isn't available.")).toBeNull();
      // #1855: each admin page has its own h1 (the layout has none; the release gate's "has its h1")
      await waitFor(() => expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1));
      cleanup();
    }
  });

  it("keeps the top bar when a page crashes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});   // React logs the thrown error
    function Boom(): never {
      throw new Error("boom");
    }
    // Same nesting as router.tsx: the page-level errorElement sits inside AppLayout.
    const crashing: RouteObject[] = [
      { element: <AppLayout />, errorElement: <ErrorPage />, children: [
          { errorElement: <ErrorPage />, children: [{ path: "*", element: <Boom /> }] },
        ] },
    ];
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], null);
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createMemoryRouter(crashing, { initialEntries: ["/anything"] })} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Something went wrong on our side.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Clubroom, home" })).toBeTruthy();
    vi.restoreAllMocks();
  });
});
