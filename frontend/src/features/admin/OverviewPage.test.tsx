import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { OverviewPage } from "./OverviewPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

type Answers = Record<string, unknown>;
const none: Answers = {
  "/api/admin/clubs": { items: [], totalElements: 0 },
  "/api/admin/revival-requests": { items: [], totalElements: 0 },
  "/api/admin/reports/club-content": { items: [], totalElements: 0 },
  "/api/admin/reports": [],
  "/api/community/reports": [],
};

/** Answers by path; an Error rejects, "pending" never answers; anything else (health) is empty. */
function renderPage(answers: Answers) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    const answer = answers[path];
    if (answer === "pending") return new Promise(() => undefined);
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve({ data: answer ?? {} });
  }) as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/admin"><OverviewPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Needs you (R8J-1 to R8J-3, #1215)", () => {
  it("says all caught up only once every count loaded and is 0", async () => {
    renderPage(none);
    expect(await screen.findByText("Nothing waits for you. All caught up.")).toBeTruthy();
  });

  it("is checking, not caught up, while a count loads", async () => {
    renderPage({ ...none, "/api/admin/reports": "pending" });
    expect(await screen.findByText("Checking what needs you…")).toBeTruthy();
    expect(screen.queryByText(/All caught up/)).toBeNull();
  });

  it("says which count it couldn't check, with Try again, never caught up", async () => {
    renderPage({ ...none, "/api/admin/reports/club-content": new Error("down") });
    expect(await screen.findByText("Couldn't check reports.")).toBeTruthy();
    expect(screen.queryByText(/All caught up/)).toBeNull();
    vi.mocked(api.GET).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/reports/club-content", expect.anything()));
  });

  it("counts every open report: club content and people or direct messages", async () => {
    renderPage({ ...none, "/api/admin/reports/club-content": { items: [{}, {}], totalElements: 3 }, "/api/admin/reports": [{ id: "r1" }, { id: "r2" }] });
    expect(await screen.findByText("open reports")).toBeTruthy();
    expect(screen.getByText("5")).toBeTruthy();
  });

  it("counts the Community's reports too, linking to Community moderation", async () => {
    renderPage({ ...none, "/api/community/reports": [{ id: "r1" }, { id: "r2" }] });
    expect((await screen.findByText("Community reports")).closest("a")?.getAttribute("href")).toBe("/community/reports");
  });
});
