import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { AuditLogPage } from "./AuditLogPage";
import { choose } from "@/shared/ui/selectTesting";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const entries = [
  { id: "e1", at: "2026-12-03T10:00:00Z", actorId: "a1", action: "CLUB_ARCHIVED", targetType: "CLUB", targetId: "c1",
    targetLabel: "Chess Club", details: { reason: "Inactive" } },
  { id: "e2", at: "2026-12-03T09:00:00Z", actorId: "a1", action: "COMMUNITY_POST_REMOVED", targetType: "COMMUNITY_POST", targetId: "p1",
    targetLabel: "Buy cheap…", details: {} },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AuditLogPage (E35-S02)", () => {
  it("lists who did what to what, and filters by action", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? ["CLUB_ARCHIVED", "COMMUNITY_POST_REMOVED"]
      : path === "/api/admin/audit/actors" ? ["a1"]
      : path === "/api/users/{userId}" ? { id: "a1", login: "omar", displayName: "Omar" }
      : { items: entries, nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);

    const log = await screen.findByRole("list", { name: "Audit log" });
    expect(within(log).getByText(/Club archived/)).toBeTruthy();
    expect(within(log).getByText("Chess Club")).toBeTruthy();
    expect(within(log).getByText("Inactive")).toBeTruthy();
    expect(within(log).getByRole("link", { name: "Buy cheap…" }).getAttribute("href")).toBe("/community/posts/p1");
    expect(await within(log).findAllByText("Omar")).toHaveLength(2);

    await choose(screen.getByRole("combobox", { name: "Action" }), "Club archived");
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/audit", { params: { query: { action: "CLUB_ARCHIVED" } } }));
  });
});

describe("AuditLogPage person filter (U-21)", () => {
  it("shows one person's entries when opened from People, with a way back to everyone", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? [] : path === "/api/admin/audit/actors" ? []
      : path === "/api/users/{userId}" ? { id: "p1", login: "ana", displayName: "Ana" }
      : { items: [], nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin/audit?person=p1"><AuditLogPage /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/audit", { params: { query: { target: "p1" } } }));
    expect(screen.getByRole("button", { name: "Show everyone" })).toBeTruthy();
  });
});
