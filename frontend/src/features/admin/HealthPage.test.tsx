import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { HealthPage, upFor } from "./HealthPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("./OpsCard", () => ({ OpsCard: () => null }));

const now = "2026-12-08T10:00:00Z";
const instance = (id: string, version: string, extra = {}) => ({
  instance: id, roles: ["api"], version, revision: "36ed5a62abc", startedAt: "2026-12-06T06:00:00Z", lastBeat: "2026-12-08T09:59:56Z",
  status: "OPERATIONAL", memory: { used: 900 * 1024 ** 2, limit: 1024 ** 3 }, previousVersion: false, ...extra,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Admin > Health (E61-S14)", () => {
  it("shows each service's instances, a rolling update, and the service's own numbers", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { checkedAt: now, deploy: null, services: [
      { id: "clubs", name: "Clubs, posts and messages", status: "UPDATING", reason: null, checkedAt: now, newestVersion: "v1.4.0", signals: {},
        instances: [instance("a1", "v1.4.0"), instance("b2", "v1.3.9", { previousVersion: true, memory: { used: 512 * 1024 ** 2, limit: 1024 ** 3 } })] },
      { id: "database", name: "database", status: "OPERATIONAL", reason: null, checkedAt: now, newestVersion: null, instances: [],
        signals: { connections: 12, maxConnections: 100, replicationLagSeconds: null } },
    ] } } as never);
    render(<QueryClientProvider client={new QueryClient()}><HealthPage /></QueryClientProvider>);
    const clubs = await screen.findByRole("region", { name: "Clubs, posts and messages" });
    expect(within(clubs).getByText(/Updating: 1 of 2 instances on/).textContent).toBe("Updating: 1 of 2 instances on v1.4.0");
    const rows = within(clubs).getAllByRole("row").slice(1);
    expect(within(rows[1]!).getByText("Previous version")).toBeTruthy();
    expect(rows[0]!.textContent).toContain("2 d 4 h");
    expect(rows[0]!.textContent).toContain("900 MB / 1.0 GB");
    // G-8 (#1612): the share as text, with an icon over 80%, never colour alone
    expect(within(rows[0]!).getByText("88% used").querySelector("svg")).toBeTruthy();
    expect(within(rows[1]!).getByText("50% used").querySelector("svg")).toBeNull();
    expect(rows[0]!.textContent).toContain("4 s ago");
    const db = screen.getByRole("region", { name: "database" });
    expect(within(db).queryByRole("table")).toBeNull();
    expect(db.textContent).toContain("Connections12 / 100");
    expect(db.textContent).not.toContain("Replication lag");                     // not reported: left out
    expect(api.GET).toHaveBeenCalledWith("/api/admin/platform/health");
  });

  it("says what share of pushes the push services accepted, and flags under 90% (G-6, #1612)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { checkedAt: now, deploy: null, services: [
      { id: "notifications", name: "Notifications and email", status: "DEGRADED", reason: "Some notifications on phones and computers aren't arriving.",
        checkedAt: now, newestVersion: null, instances: [], signals: { backlog: 0, failedLastHour: 3, emailsGivenUp: 0, pushesAcceptedShare: 0.84 } },
    ] } } as never);
    render(<QueryClientProvider client={new QueryClient()}><HealthPage /></QueryClientProvider>);
    const section = await screen.findByRole("region", { name: "Notifications and email" });
    expect(section.textContent).toContain("Pushes accepted (last hour)84%");
    expect(within(section).getByText("84%").querySelector("svg")).toBeTruthy();         // never colour alone
  });

  it("words uptime shortly", () => {
    expect(upFor(12_000)).toBe("12 s");
    expect(upFor(4 * 60_000)).toBe("4 min");
    expect(upFor((3 * 60 + 12) * 60_000)).toBe("3 h 12 min");
    expect(upFor((2 * 24 + 4) * 3_600_000)).toBe("2 d 4 h");
  });
});
