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

describe("Clubroom's own problems come first (HO-1, HO-2, #1388)", () => {
  const service = (id: string, name: string, status: string, reason: string | null = null) => ({ id, name, status, reason, checkedAt: null, newestVersion: null, instances: [], signals: {} });
  const health = (...services: object[]) => ({ checkedAt: "2026-12-15T14:05:00Z", deploy: null, services });

  it("lists them worst first, each naming its row and opening it, and never says all caught up", async () => {
    renderPage({ ...none,
      "/api/admin/platform/health": health(service("notifications", "Notifications and email", "DEGRADED", "Slower than usual."),
        service("pictures", "Pictures and files", "DEGRADED", "We can't check this right now."), service("signing-in", "Signing in", "DOWN"),
        service("live-updates", "Live updates", "DOWN")),
      "/api/admin/ops": { outbox: [], emails: { failed: 0 }, tickets: {}, fortyTwoApp: { state: "REFUSED", since: "2026-12-15T13:00:00Z", checkedAt: "2026-12-15T14:00:00Z" } },
    });
    const list = await screen.findByRole("region", { name: "Clubroom's problems" });
    const lines = [...list.querySelectorAll("li")].map((li) => li.textContent?.replace("Open Health", "").trim());
    expect(lines).toEqual([
      "Signing in isn't working.",
      "Live updates aren't working.",                                                    // #1388: a plural row's verb
      "Log in with 42 isn't working: 42 is refusing Clubroom's app.",
      "Notifications and email are late.",                                               // AR-1b's words for Partly working
      "We can't check Pictures and files right now.",
    ]);
    expect(screen.getByRole("link", { name: /42 is refusing/ }).getAttribute("href")).toBe("/admin/health#health-signing-in");   // until #1361
    expect(screen.getByRole("link", { name: /Signing in isn't working/ }).getAttribute("href")).toBe("/admin/health#health-signing-in");
    expect(screen.getByText(/Checked at/).textContent).toMatch(/Checked at \d\d:\d\d\./);
    expect(screen.queryByText(/All caught up/)).toBeNull();
    expect(screen.queryByText("Something on the platform is late.")).toBeNull();          // HO-2: named lines instead
  });

  it("puts focus back on the line that was opened, after Back from Health (UXW-60, #1388)", async () => {
    renderPage({ ...none,
      "/api/admin/platform/health": health(service("signing-in", "Signing in", "DOWN")),
      "/api/admin/ops": { outbox: [], emails: { failed: 0 }, tickets: {} } });
    fireEvent.click(await screen.findByRole("link", { name: /Signing in isn't working/ }));
    cleanup();
    renderPage({ ...none,
      "/api/admin/platform/health": health(service("signing-in", "Signing in", "DOWN")),
      "/api/admin/ops": { outbox: [], emails: { failed: 0 }, tickets: {} } });
    const line = await screen.findByRole("link", { name: /Signing in isn't working/ });
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("names late background work, emails that weren't sent and the tracker", async () => {
    renderPage({ ...none, "/api/admin/platform/health": health(),
      "/api/admin/ops": { outbox: [{ listener: "x", count: 3, oldest: "2026-01-01T13:50:00Z" }], emails: { failed: 2 }, tickets: { oldestUnsent: "2026-01-01T00:00:00Z" } } });
    expect(await screen.findByText(/^Background work is late \(since \d\d:\d\d\)\.$/)).toBeTruthy();
    expect(screen.getByText("2 emails couldn't be sent.")).toBeTruthy();
    expect(screen.getByText("Help requests aren't reaching the issue tracker.")).toBeTruthy();
  });

  it("says when it couldn't check Clubroom's health, with Try again, and isn't caught up", async () => {
    renderPage({ ...none, "/api/admin/platform/health": new Error("down") });
    expect(await screen.findByText("Couldn't check Clubroom's health.")).toBeTruthy();
    expect(screen.queryByText(/All caught up/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("is all caught up, with when it was checked, once nothing waits and nothing's wrong", async () => {
    renderPage({ ...none, "/api/admin/platform/health": health(service("clubs", "Clubs, posts and messages", "OPERATIONAL")), "/api/admin/ops": { outbox: [], emails: {}, tickets: {} } });
    expect(await screen.findByText("Nothing waits for you. All caught up.")).toBeTruthy();
    expect(screen.getByText(/Checked at/)).toBeTruthy();
  });
});
