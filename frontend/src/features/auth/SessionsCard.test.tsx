import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { SessionsCard } from "./SessionsCard";
import { TestRouter } from "@/shared/navigation/testing";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Your sessions (SD-1, #1188)", () => {
  it("says tokens and connected apps keep working, only when there are some (DE-1, #1114)", async () => {
    const sessions = [{ id: "s1", device: "Firefox", current: true, lastActiveAt: new Date().toISOString() },
      { id: "s2", device: "Chrome", current: false, lastActiveAt: new Date().toISOString() }];
    const reply = (tokens: object[], apps: object[]) => vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me/tokens" ? tokens : path === "/api/me/authorized-apps" ? apps : sessions })) as never);
    reply([], []);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);
    expect(await screen.findByRole("button", { name: "Log out other devices" })).toBeTruthy();
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/me/authorized-apps"));
    expect(screen.queryByText(/keep working/)).toBeNull();
    cleanup();
    reply([{ id: "t1" }], [{ id: "a1" }]);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);
    const hint = await screen.findByText(/Your personal tokens and connected apps keep working\. Remove them in/);
    expect(hint.textContent).toBe("Your personal tokens and connected apps keep working. Remove them in Settings › Developer and Settings › Connected apps.");
    expect(screen.getByRole("button", { name: "Log out other devices" }).getAttribute("aria-describedby")).toBe(hint.id);
    expect(screen.getByRole("link", { name: "Settings › Connected apps" }).getAttribute("href")).toBe("/settings/apps");
    cleanup();
    reply([{ id: "t1" }], []);                                                   // only the kind there is
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);
    expect((await screen.findByText(/keep working/)).textContent).toBe("Your personal tokens keep working. Remove them in Settings › Developer.");
    cleanup();
    reply([], [{ id: "a1" }]);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);
    expect((await screen.findByText(/keep working/)).textContent).toBe("Your connected apps keep working. Remove them in Settings › Connected apps.");
  });

  it("lists the sessions with this device marked, and logs out one or all the others", async () => {
    const hourAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    vi.mocked(api.GET).mockResolvedValue({ data: [
      { id: "s1", device: "Firefox on Linux", place: null, lastActiveAt: new Date().toISOString(), current: true },
      { id: "s2", device: "Chrome on a Mac", place: "Lisbon", lastActiveAt: hourAgo, current: false },
    ] } as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { loggedOut: 1 } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);

    expect(await screen.findByText("This device")).toBeTruthy();
    expect(screen.getByText(/Chrome on a Mac · Lisbon · active 2 hours ago/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log out Chrome on a Mac" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/sessions/{sessionId}", { params: { path: { sessionId: "s2" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Log out other devices" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/sessions/log-out-others"));
  });

  it("after a Log out, says which device and moves focus to the next row's, then to Log out other devices (DS-1)", async () => {
    const now = new Date().toISOString();
    let rows = [
      { id: "s1", device: "Firefox on Linux", place: null, lastActiveAt: now, current: true },
      { id: "s2", device: "Chrome on a Mac", place: null, lastActiveAt: now, current: false },
      { id: "s3", device: "Safari on iPhone", place: null, lastActiveAt: now, current: false },
    ];
    vi.mocked(api.GET).mockImplementation((async () => ({ data: rows })) as never);
    vi.mocked(api.DELETE).mockImplementation((async (_path: string, init: { params: { path: { sessionId: string } } }) => {
      rows = rows.filter((row) => row.id !== init.params.path.sessionId);
      return {};
    }) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionsCard /></TestRouter></QueryClientProvider>);

    fireEvent.click(await screen.findByRole("button", { name: "Log out Chrome on a Mac" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Logged out Chrome on a Mac."));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Log out Safari on iPhone" })));
    fireEvent.click(screen.getByRole("button", { name: "Log out Safari on iPhone" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Logged out Safari on iPhone."));
    // the last one: no other device is left, so focus goes to the list
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("list", { name: "Your sessions" })));
  });

  it("says when the sessions couldn't load, with Try again (WQ-2)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionsCard /></QueryClientProvider>);
    expect(await screen.findByText("Couldn't load your sessions.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });
});
