import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { WelcomeDialog } from "./WelcomeDialog";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Welcome after a prepared account's first Login with 42 (E37-S02)", () => {
  it("names the 42 login, shows what's waiting, and goes away on Continue", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ clubId: "c1", name: "Chess Club", owner: true, roles: [{ name: "Organiser" }] }] } as never);
    vi.mocked(api.POST).mockResolvedValue({} as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter>
      <WelcomeDialog me={{ id: "u1", login: "ana-club", displayName: "Ana Silva", fortyTwoLogin: "asilva", welcomePending: true }} />
    </TestRouter></QueryClientProvider>);
    expect(screen.getByRole("heading", { name: "Welcome, Ana" })).toBeTruthy();
    expect(screen.getByText(/linked to 42 \(login: asilva\)/)).toBeTruthy();
    expect(await screen.findByText("Chess Club")).toBeTruthy();
    expect(screen.getByText(/owner · Organiser/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/welcome-seen"));
  });

  it("closes on a failed dismiss without marking the person confirmed (#432 review)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    vi.mocked(api.POST).mockRejectedValue(new Error("offline"));
    const client = new QueryClient();
    render(<QueryClientProvider client={client}><TestRouter>
      <WelcomeDialog me={{ id: "u1", login: "ana-club", displayName: "Ana Silva", welcomePending: true }} />
    </TestRouter></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Welcome, Ana" })).toBeNull());
    await waitFor(() => expect(api.POST).toHaveBeenCalledOnce());
    expect(client.getQueryState(["me"])).toBeUndefined();                // nothing written: a guess stays a guess
  });
});
