import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { StatusPage } from "./StatusPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: me }) }));
let me: { admin?: boolean } | null = null;

function renderPage(status: unknown) {
  vi.mocked(api.GET).mockResolvedValue({ data: status } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><StatusPage /></TestRouter></QueryClientProvider>);
}

const at = "2026-12-08T22:19:00Z";
const row = (id: string, name: string, group: string, status: string, extra = {}) => ({ id, name, group, status, reason: null, checkedAt: at, ...extra });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  me = null;
});

describe("StatusPage (E61-S14)", () => {
  it("groups the rows, words each state, and sums up with the worst", async () => {
    renderPage({ status: "DOWN", checkedAt: at, services: [
      row("signing-in", "Signing in", "clubroom", "OPERATIONAL"),
      row("live-updates", "Live updates", "clubroom", "UPDATING"),
      row("notifications", "Notifications and email", "outside", "DOWN", { reason: "No notifications or emails are going out right now." }),
      row("public-pages", "Calendar feeds and public pages", "outside", "DEGRADED"),
      { id: "app", name: "App", status: "OPERATIONAL" },                         // an old ungrouped row: not shown
    ] });
    // only notifications is down: the core works, so it doesn't say the whole site is down (SP-2)
    expect((await screen.findByRole("status")).textContent).toContain("Some things aren't working. Everything else works.");
    expect(screen.getByRole("status").textContent).toContain("Partly down");                // not "Not working" above "everything else works"
    expect(api.GET).toHaveBeenCalledWith("/api/public/status");
    const inside = screen.getByRole("region", { name: "In Clubroom" });
    expect(within(inside).getAllByRole("listitem").map((li) => li.querySelector(".sr-only")?.textContent))
      .toEqual([": Working.", ": Updating. Back in a minute or two."]);
    const outside = screen.getByRole("region", { name: "Outside Clubroom" });
    expect(within(outside).getByText("No notifications or emails are going out right now.", { selector: "p" })).toBeTruthy();
    expect(within(outside).getByText("Slower than usual.", { selector: "p" })).toBeTruthy();
    expect(screen.queryByText("App")).toBeNull();
    expect(screen.queryByText(/Instance details/)).toBeNull();                 // admins only
  });

  it("says an update calmly, and when a row was last checked if that was a while ago", async () => {
    me = { admin: true };
    renderPage({ status: "UPDATING", checkedAt: at, services: [
      row("clubs", "Clubs, posts and messages", "clubroom", "UPDATING", { checkedAt: "2026-12-08T22:15:00Z" }),
      row("pictures", "Pictures and files", "clubroom", "OPERATIONAL", { checkedAt: "2026-12-08T22:18:30Z" }),
    ] });
    expect((await screen.findByRole("status")).textContent).toContain("We're updating Clubroom.");
    expect(screen.getAllByText(/^Last checked/).map((p) => p.textContent)).toEqual(["Last checked 22:15"]);
    expect(screen.getByRole("link", { name: "Instance details" }).getAttribute("href")).toBe("/admin/health");
  });

  it("says the whole site is down only when signing in or the core is", async () => {
    renderPage({ status: "DOWN", checkedAt: at, services: [
      row("signing-in", "Signing in", "clubroom", "DOWN"), row("clubs", "Clubs, posts and messages", "clubroom", "DOWN"),
    ] });
    expect((await screen.findByRole("status")).textContent).toContain("Clubroom isn't working right now. The team is on it.");
  });

  it("says so when nothing answers", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("Failed to fetch"));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><StatusPage /></TestRouter></QueryClientProvider>);
    expect((await screen.findByRole("alert")).textContent).toContain("isn't answering");
  });
});
