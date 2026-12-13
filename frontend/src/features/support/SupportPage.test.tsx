import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { SupportPage } from "./SupportPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

function renderPage() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><SupportPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SupportPage (HR-2, HR-4)", () => {
  const now = new Date().toISOString();
  it("lists my requests with their status, waiting and unread ones first, above Ask us", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
        { number: 16, type: "QUESTION", title: "Calendar export", status: "OPEN", updatedAt: now },
        { number: 17, type: "BUG", title: "The Join button does nothing", status: "RESOLVED", updatedAt: now },
        { number: 18, type: "SUGGESTION", title: "Dark calendar", status: "WAITING_ON_REPORTER", updatedAt: "2026-01-01T00:00:00Z" },
        { number: 19, type: "QUESTION", title: "Busy and push", status: "OPEN", unread: true, updatedAt: "2026-01-01T00:00:00Z" },
      ] } as never);
    renderPage();

    const first = await screen.findByRole("link", { name: /Dark calendar/ });
    expect(first.getAttribute("href")).toBe("/support/18");
    expect(first.textContent).toContain("Waiting for you");
    expect(first.textContent).toContain("T-18 · An idea");
    expect(screen.getAllByRole("link").filter((l) => l.getAttribute("href")?.startsWith("/support/1")).map((l) => l.getAttribute("href")))
      .toEqual(["/support/18", "/support/19", "/support/16", "/support/17"]);
    expect(screen.getByRole("link", { name: /Busy and push/ }).textContent).toContain("New answer");
    expect(screen.getByRole("link", { name: /The Join button does nothing/ }).textContent).toContain("Done");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(["Your requests", "Common questions", "Still stuck? Ask us"]);
  });

  it("folds requests closed over 30 days ago under Closed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
        { number: 3, type: "BUG", title: "Old one", status: "RESOLVED", closedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
        { number: 4, type: "BUG", title: "Recent one", status: "OPEN", updatedAt: now },
      ] } as never);
    renderPage();
    expect(await screen.findByText("Closed (1)")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Common questions", "Still stuck? Ask us", "Your requests"]);
  });

  it("shows only Ask us, with the answer time, when there are none", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    renderPage();
    expect((await screen.findByRole("link", { name: "Ask a question or report a problem" })).getAttribute("href")).toBe("/support/new");
    expect(screen.getByText("We usually answer within 2 days.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Your requests" })).toBeNull());
  });

  it("says when the requests couldn't load, and Ask us still works", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    renderPage();
    expect(await screen.findByText(/Couldn't load your requests/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ask a question or report a problem" })).toBeTruthy();
  });

  it("opens one common question at a time, all closed at first", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    renderPage();
    const busy = screen.getByRole("button", { name: "What does Busy do?" });
    const club = screen.getByRole("button", { name: "How do I find a club?" });
    expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(5);
    fireEvent.click(busy);
    expect(busy.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/They wait in the bell/)).toBeTruthy();
    fireEvent.click(club);
    expect(busy.getAttribute("aria-expanded")).toBe("false");
    expect(club.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/They wait in the bell/).closest("[hidden]")).not.toBeNull();   // kept for aria-controls, hidden
    await screen.findByText("We usually answer within 2 days.");
  });
});
