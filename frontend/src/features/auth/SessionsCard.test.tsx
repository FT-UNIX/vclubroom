import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { SessionsCard } from "./SessionsCard";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Your sessions (SD-1, #1188)", () => {
  it("lists the sessions with this device marked, and logs out one or all the others", async () => {
    const hourAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    vi.mocked(api.GET).mockResolvedValue({ data: [
      { id: "s1", device: "Firefox on Linux", place: null, lastActiveAt: new Date().toISOString(), current: true },
      { id: "s2", device: "Chrome on a Mac", place: "Lisbon", lastActiveAt: hourAgo, current: false },
    ] } as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { loggedOut: 1 } } as never);
    render(<QueryClientProvider client={new QueryClient()}><SessionsCard /></QueryClientProvider>);

    expect(await screen.findByText("This device")).toBeTruthy();
    expect(screen.getByText(/Chrome on a Mac · Lisbon · active 2 hours ago/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log out Chrome on a Mac" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/sessions/{sessionId}", { params: { path: { sessionId: "s2" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Log out other devices" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/sessions/log-out-others"));
  });

  it("says when the sessions couldn't load, with Try again (WQ-2)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionsCard /></QueryClientProvider>);
    expect(await screen.findByText("Couldn't load your sessions.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });
});
