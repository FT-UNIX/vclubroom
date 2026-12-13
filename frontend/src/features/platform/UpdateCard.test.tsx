import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { UpdateCard } from "./UpdateCard";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

const PAST = new Date(Date.now() - 86_400_000).toISOString();
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

const BEFORE = new Date(Date.now() - 30 * 86_400_000).toISOString();

function serve({ cutAt = PAST, seen = null as string | null, createdAt = BEFORE as string | null } = {}) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
    path === "/api/public/announcement" ? { cutAt, sessionsEndAt: null, version: "1.5.0" } : { id: "u1", updateCardSeen: seen, createdAt: createdAt ?? undefined } })) as never);
}

function renderCard() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><h1 id="home-title" tabIndex={-1}>Hey</h1><UpdateCard /></TestRouter></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Home's Clubroom has been updated card (AN-3, #1236)", () => {
  it("shows after the cut until this account has seen it, and Dismiss hides it everywhere", async () => {
    serve();
    vi.mocked(api.POST).mockResolvedValue({} as never);
    renderCard();
    expect(await screen.findByRole("heading", { name: "Clubroom has been updated" })).toBeTruthy();
    expect(screen.getByText("A new Home, notifications on your phone, and clearer messages when something goes wrong.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See what's new" }).getAttribute("href")).toBe("/changelog");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull();
    expect(document.activeElement?.id).toBe("home-title");                // UC-2
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/update-card-seen", { body: { version: "1.5.0" } }));
  });

  it("isn't shown before the cut, once this version was seen, or to accounts created after the cut (UC-1)", async () => {
    for (const setup of [{ cutAt: FUTURE }, { seen: "1.5.0" }, { createdAt: new Date().toISOString() }, { createdAt: null }]) {             // null: /api/me without createdAt
      serve(setup);
      renderCard();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(screen.queryByRole("heading", { name: "Clubroom has been updated" })).toBeNull();
      cleanup();
    }
  });
});
