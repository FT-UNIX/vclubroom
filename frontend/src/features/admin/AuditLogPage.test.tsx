import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  it("says nothing matches the filters, with Clear filters; names a deleted target instead of its id; days are Lisbon's (#1430)", async () => {
    const gone = [{ id: "e3", at: "2026-12-03T08:00:00Z", actorId: "a1", action: "CLUB_ARCHIVED", targetType: "CLUB", targetId: "c9", details: {} }];
    vi.mocked(api.GET).mockImplementation(((path: string, init?: { params?: { query?: { action?: string } } }) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? ["CLUB_ARCHIVED"]
      : path === "/api/admin/audit/actors" ? ["a1"]
      : path === "/api/users/{userId}" ? { id: "a1", login: "omar", displayName: "Omar" }
      : { items: init?.params?.query?.action ? [] : gone, nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);

    const log = await screen.findByRole("list", { name: "Audit log" });
    expect(within(log).getByText("a deleted club")).toBeTruthy();                       // AD-5
    expect(within(log).queryByText(/c9/)).toBeNull();
    expect(within(log).queryByRole("link", { name: "a deleted club" })).toBeNull();

    await choose(screen.getByRole("combobox", { name: "Action" }), "Club archived");
    expect(await screen.findByText("Nothing matches these filters.")).toBeTruthy();       // AD-3
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("a deleted club")).toBeTruthy();

    // AD-4: 8 Dec in Lisbon (UTC+0 in winter) starts at midnight UTC, whatever the device's zone; the field shows it
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-08" } });
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/audit", { params: { query: { from: "2026-12-08T00:00:00.000Z" } } }));
    expect((screen.getByLabelText("From") as HTMLInputElement).value).toBe("2026-12-08");
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-07-08" } });   // summer: UTC+1
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/audit",
      { params: { query: { from: "2026-12-08T00:00:00.000Z", to: "2026-07-08T22:59:59.999Z" } } }));
  });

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

describe("AuditLogPage admin words (AC-12, #1251)", () => {
  it("names admin and account changes in words, and says when removing an admin came with a disable", async () => {
    const admin = (id: string, action: string, details: object = {}) => ({ id, at: "2026-12-03T10:00:00Z", actorId: "a1", action,
      targetType: "USER", targetId: "u9", targetLabel: "Ana Silva", details });
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? [] : path === "/api/admin/audit/actors" ? ["a1"]
      : path === "/api/users/{userId}" ? { id: "a1", login: "omar", displayName: "Omar" }
      : { items: [admin("g", "ADMIN_GRANTED"), admin("r", "ADMIN_REMOVED"), admin("rd", "ADMIN_REMOVED", { withDisable: "true" }),
          admin("d", "ACCOUNT_DISABLED"), admin("e", "ACCOUNT_ENABLED")], nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);
    const log = await screen.findByRole("list", { name: "Audit log" });
    for (const words of ["Made an admin", "Admin rights removed, account disabled", "Account disabled", "Account enabled"]) {
      expect(within(log).getByText(new RegExp(words))).toBeTruthy();
    }
    expect(within(log).getAllByText(/Admin rights removed/)).toHaveLength(2);
  });

  it("says an admin deleted an account on request, with the Help request when it's known (#1226, AL-1)", async () => {
    const deleted = (id: string, targetLabel: string | undefined, details: object) => ({ id, at: "2026-12-03T10:00:00Z", actorId: "a1",
      action: "USER_DELETED", targetType: "USER", targetId: "u9", targetLabel, details });
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? ["USER_DELETED"] : path === "/api/admin/audit/actors" ? ["a1"]
      : path === "/api/users/{userId}" ? { id: "a1", login: "ana", displayName: "Ana Faria" }
      : { items: [deleted("x", "Deleted account", { reason: "Asked through Help", ticketNumber: 142 }),
          deleted("y", "Deleted account", { reason: "Asked by email" })], nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);
    const log = await screen.findByRole("list", { name: "Audit log" });
    const rows = await waitFor(() => {
      const texts = within(log).getAllByRole("listitem").map((li) => li.querySelector("span")?.textContent?.replace(/[\u2066-\u2069]/g, ""));
      expect(texts[0]).toBe("Ana Faria deleted an account on request (Help request T-142) · Deleted account");   // never the old name; T-, not # (WQ-7)
      return texts;
    });
    expect(rows[1]).toBe("Ana Faria deleted an account on request · Deleted account");   // no reference: no parenthesis
    await choose(screen.getByRole("combobox", { name: "Action" }), "Account deleted");    // the filter's own label
  });

  it("names the Clubroom team's pin, its undo and its end in words, with the day it runs until (#1669, AL-1)", async () => {
    const pin = (id: string, action: string, details: object = {}) => ({ id, at: "2026-12-03T10:00:00Z", actorId: "a1", action,
      targetType: "COMMUNITY_POST", targetId: "p1", targetLabel: "Kit list", details });
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? [] : path === "/api/admin/audit/actors" ? ["a1"]
      : path === "/api/users/{userId}" ? { id: "a1", login: "omar", displayName: "Omar" }
      : { items: [pin("p", "COMMUNITY_POST_TEAM_PINNED", { until: "2027-01-19T10:00:00Z", replaced: null, restored: false }),
          pin("b", "COMMUNITY_POST_TEAM_PINNED", { until: "2027-01-19T10:00:00Z", replaced: null, restored: true }),
          pin("u", "COMMUNITY_POST_TEAM_UNPINNED")], nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);
    const log = await screen.findByRole("list", { name: "Audit log" });
    expect(within(log).getByText(/Pinned to the top of Community/)).toBeTruthy();
    expect(within(log).getByText(/Pin put back/)).toBeTruthy();
    expect(within(log).getByText(/Unpinned from the top of Community/)).toBeTruthy();
    expect(within(log).getAllByText("Until: Tue 19 Jan 2027")).toHaveLength(2);
    expect(within(log).queryByText(/restored|replaced/)).toBeNull();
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

describe("AuditLogPage's Clubroom setup (#1603)", () => {
  it("names the setup migration's entries Clubroom setup, never An admin, and looks nobody up for it", async () => {
    const setup = "00000000-0000-0000-0000-000000000000";
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/audit/actions" ? [] : path === "/api/admin/audit/actors" ? [setup]
      : path === "/api/users/{userId}" ? null
      : { items: [{ id: "s1", at: "2026-12-03T10:00:00Z", actorId: setup, actorLabel: "Clubroom setup", action: "ADMIN_REMOVED",
          targetType: "USER", targetId: "u9", targetLabel: "Ana Silva", details: { withDisable: "true" } }], nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);
    const log = await screen.findByRole("list", { name: "Audit log" });
    expect(within(log).getByText("Clubroom setup")).toBeTruthy();
    expect(within(log).queryByText("An admin")).toBeNull();
    expect((vi.mocked(api.GET).mock.calls as unknown as [string][]).some(([path]) => path === "/api/users/{userId}")).toBe(false);
  });

  it("shows labelled details only, and a gone admin as Deleted account (AL-2, #1679)", async () => {
    const rows = [{ id: "e4", at: "2026-12-03T08:00:00Z", actorId: "gone", action: "ADMIN_REMOVED", targetType: "USER", targetId: "u1",
      targetLabel: "Ana", details: { reason: "Left the team", withDisable: "false", userId: "u1" } }];
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/users/{userId}"
      ? Promise.reject(new Error("404"))
      : Promise.resolve({ data: path === "/api/admin/audit/actions" ? ["ADMIN_REMOVED", "USER_TWO_FACTOR_RESET"]
        : path === "/api/admin/audit/actors" ? ["gone"] : { items: rows, nextBefore: null } })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><AuditLogPage /></TestRouter></QueryClientProvider>);
    const log = await screen.findByRole("list", { name: "Audit log" });
    expect(within(log).getByText("Left the team")).toBeTruthy();
    expect(within(log).getByText("Reason:")).toBeTruthy();
    expect(within(log).queryByText(/withDisable|userId/)).toBeNull();
    expect(await within(log).findByText("Deleted account")).toBeTruthy();
  });
});
