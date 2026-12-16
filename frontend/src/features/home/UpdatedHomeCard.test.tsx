import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { noteServerVersion, resetAppUpdate } from "@/shared/lib/appUpdate";
import { HomeCards } from "./HomeCards";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { existedBefore } from "@/shared/lib/switchNote";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("@/features/membership", () => ({
  useMyInvitations: () => ({ data: [], isError: false, refetch: vi.fn(), isRefetching: false }),
  OwnershipInvitations: () => null,
}));
vi.mock("@/features/presence", () => ({ useBusyForDays: () => false, BusyHomeCard: () => null }));

function renderCards(me: object) {
  const client = new QueryClient();
  client.setQueryData(["me"], me);
  vi.mocked(api.GET).mockResolvedValue({ data: me } as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
  render(<QueryClientProvider client={client}><TestRouter><main id="main"><h1>Hey, Ana</h1><HomeCards /></main></TestRouter></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.clearAllMocks(); resetAppUpdate(); });

describe("Clubroom has been updated (AN-3, #1236 RD-5)", () => {
  it("dismissed on Home before What's new, still leaves Logged out once? to its person, and only theirs (WN-2a, #1861)", async () => {
    setSignedInAs("u1");
    try {
      renderCards({ id: "u1", login: "ana", updateCardDue: true });
      fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
      await waitFor(() => expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull());
      // What's new opened afterwards: updateCardDue is false now, but what keeps the note Ana's is remembered
      // (useJustAfterTheSwitch shows it from this; its own tests cover that rule)
      expect(existedBefore({ id: "u1" })).toBe(true);
      setSignedInAs("u2");                                                     // Rui on the same browser
      expect(existedBefore({ id: "u2" })).toBe(false);
    } finally {
      localStorage.clear();
      setSignedInAs(undefined);
    }
  });

  it("waits while the tab is behind, so it never stacks with the update bar (FUB-2, #1359)", async () => {
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    renderCards({ id: "u1", login: "ana", updateCardDue: true });
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull();
    act(resetAppUpdate);                                   // up to date again (after a Reload): the card shows
    expect(await screen.findByRole("heading", { name: "Clubroom has been updated" })).toBeTruthy();
  });

  it("shows once to an account from before the cut, links to the 1.5.0 notes, and Dismiss hides it everywhere", async () => {
    renderCards({ id: "u1", login: "ana", updateCardDue: true });
    expect(await screen.findByRole("heading", { name: "Clubroom has been updated" })).toBeTruthy();
    expect(screen.getByText("A new Home, notifications on your phone, and clearer messages when something goes wrong.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See what's new" }).getAttribute("href")).toBe("/whats-new#v1-5-0");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull());
    expect(api.POST).toHaveBeenCalledWith("/api/me/update-card/dismiss");
    // P1236C-1: no other card, so Home's h1 takes focus, never the body
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Hey, Ana" })));
  });

  it("comes back with focus on its Dismiss when dismissing fails (P1236C-1)", async () => {
    renderCards({ id: "u1", login: "ana", updateCardDue: true });
    vi.mocked(api.POST).mockRejectedValue(new Error("offline"));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Dismiss" })));
    expect(screen.getByRole("heading", { name: "Clubroom has been updated" })).toBeTruthy();
  });

  it("never shows to a newer account, or while the server doesn't say", () => {
    renderCards({ id: "u2", login: "new", updateCardDue: false });
    expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull();
    cleanup();
    renderCards({ id: "u3", login: "old" });
    expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull();
  });
});
