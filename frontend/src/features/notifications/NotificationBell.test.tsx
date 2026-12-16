import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { notificationKeys } from "./api";
import { NotificationBell } from "./NotificationBell";

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
const live = vi.hoisted(() => ({ handlers: new Map<string, () => void>() }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: () => void) => { if (destination) live.handlers.set(destination, handler); },
}));

const items = [
  { id: "n1", type: "NEW_POST", title: "Friday blitz", body: "Bring a clock", link: "/posts/p1", read: false, createdAt: new Date().toISOString() },
  { id: "n2", type: "CLUB_APPROVED", title: "Chess Club is approved", link: "/c/chess", read: true, createdAt: new Date().toISOString() },
];

/** The unread count the server reports, whenever and however often it's asked: tests change it explicitly. */
let unreadCount = 0;

function backend(count: number) {
  unreadCount = count;
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/notifications/unread-count" ? { count: unreadCount } : { items, nextCursor: null },
  })) as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
}

/**
 * On a heavily loaded machine a render (router, menu, two fetches) can take well over findBy's default 1 s (#353):
 * give it room. A passing test still moves on as soon as the bell shows what it should.
 */
const underLoad = { timeout: 10_000 };
/** Room for those waits inside the test, past Vitest's default 5 s per test. */
const testUnderLoad = 30_000;

function renderBell(queryClient = new QueryClient()) {
  render(<QueryClientProvider client={queryClient}><TestRouter url="/" path="/" routes={{ "/posts/:postId": <p>post page</p> }} onReady={(handle) => { router = handle; }}><NotificationBell /></TestRouter></QueryClientProvider>);
  return router;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NotificationBell", () => {
  it("shows the unread count, live", async () => {
    backend(1);
    const queryClient = new QueryClient();
    renderBell(queryClient);

    expect(await screen.findByRole("button", { name: "Notifications, 1 unread" }, underLoad)).toBeTruthy();
    unreadCount = 2;                                                               // a new notification arrives
    act(() => live.handlers.get("/user/queue/notifications")?.());                 // a push: ask again
    // The push started a refetch: wait for that fetch itself, then for the bell to show it (React Query tells the
    // component on its next tick), rather than racing both against findBy's default 1 s.
    expect(queryClient.isFetching({ queryKey: notificationKeys.unreadCount })).toBe(1);
    await act(() => queryClient.refetchQueries({ queryKey: notificationKeys.unreadCount }, { cancelRefetch: false }));
    expect(await screen.findByRole("button", { name: "Notifications, 2 unread" }, underLoad)).toBeTruthy();
  }, testUnderLoad);

  it("lifts \"99+\" above the bell, so the bell stays in view (#822)", async () => {
    backend(1);
    unreadCount = 204;
    renderBell();
    const bell = await screen.findByRole("button", { name: "Notifications, 204 unread" }, underLoad);
    const badge = bell.querySelector("[data-slot=count-badge]")!;
    expect(badge.querySelector(".max-md\\:hidden")?.textContent).toBe("99+");   // the desktop top bar
    expect(badge.querySelector(".md\\:hidden")?.textContent).toBe("9+");        // UXM-126 (#1809): a phone's bell
    expect(badge.className).toContain("md:-top-2.5");                             // lifted only where it's wide
  }, testUnderLoad);

  it("opens a notification: marks it read and goes to its target", async () => {
    backend(1);
    const router = renderBell();

    fireEvent.click(await screen.findByRole("button", { name: "Notifications, 1 unread" }, underLoad));
    // NT-1 (#1070): the bell's body has two lines, not one cut line
    expect((await screen.findByText("Bring a clock")).className).toContain("line-clamp-2");
    fireEvent.click(await screen.findByRole("menuitem", { name: /Friday blitz/ }));

    await waitFor(() => expect(router.location().pathname).toBe("/posts/p1"));
    expect(api.POST).toHaveBeenCalledWith("/api/notifications/{notificationId}/read", { params: { path: { notificationId: "n1" } } });
  }, testUnderLoad);

  it("never says there's nothing while it loads or after a failure, and Try again asks again (NF-1, #1706)", async () => {
    let list: () => Promise<unknown> = () => new Promise(() => {});                       // still loading
    unreadCount = 4;
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/notifications/unread-count"
      ? Promise.resolve({ data: { count: unreadCount } }) : list()) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderBell(client);
    fireEvent.click(await screen.findByRole("button", { name: "Notifications, 4 unread" }, underLoad));
    await screen.findByRole("menuitem", { name: "See all" }, underLoad);
    expect(screen.queryByText("No notifications yet.")).toBeNull();
    cleanup();

    list = () => Promise.reject(new Error("down"));
    renderBell(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    fireEvent.click(await screen.findByRole("button", { name: "Notifications, 4 unread" }, underLoad));
    expect(await screen.findByText("Couldn't load notifications.", {}, underLoad)).toBeTruthy();
    expect(screen.queryByText("No notifications yet.")).toBeNull();
    expect(screen.getByRole("menuitem", { name: "See all" })).toBeTruthy();
    list = () => Promise.resolve({ data: { items, nextCursor: null } });
    fireEvent.click(screen.getByRole("menuitem", { name: "Try again" }));
    expect(await screen.findByRole("menuitem", { name: /Friday blitz/ }, underLoad)).toBeTruthy();
  }, testUnderLoad);

  it("says there are none yet only when there are none (NF-2)", async () => {
    unreadCount = 0;
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/notifications/unread-count" ? { count: 0 } : { items: [], nextCursor: null },
    })) as never);
    renderBell();
    fireEvent.click(await screen.findByRole("button", { name: "Notifications" }, underLoad));
    expect(await screen.findByText("No notifications yet.", {}, underLoad)).toBeTruthy();
    // PW-07 (#1074): at a 320 px screen the menu keeps a margin instead of its 320 px touching both edges
    expect(document.querySelector("[data-bell]")?.className).toContain("w-[min(20rem,calc(100vw-1rem))]");
  }, testUnderLoad);
});
