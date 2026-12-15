import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { formatTime } from "@/shared/lib/dates";
import { type OpsReport, type PlatformHealth, useOps } from "./api";
import { STUCK_AFTER_MS, TRACKER_LATE_MS } from "./OpsCard";

/** One of Clubroom's own problems, as Overview lists it (AR-1b): what, how bad, and where it's dealt with. */
export type HealthProblem = { key: string; line: string; tone: "destructive" | "warning"; to: string };

/** The 42 app's own check (#1363, AC-15), in the ops report while it's known. */
type FortyTwoApp = { state: "WORKING" | "REFUSED" | "DOWN"; since: string; checkedAt: string };

/** The backend's "can't check" reason (ops status.rs CANT_CHECK). */
const CANT_CHECK = "We can't check this right now.";
const since = (iso: string | null | undefined) => (iso ? ` (since ${formatTime(iso)})` : "");

/**
 * HO-1 (#1388, admin-console AR-1b): Clubroom's own problems, worst first, each naming its row: a row that's Not
 * working, then 42 refusing Clubroom's app, then a row that's Partly working, then late background work. The same
 * states Health and /status show. A service's "since" shows once the server sends it (only the 42 app's does today).
 */
export function healthProblems(health: PlatformHealth | undefined, ops: OpsReport | undefined, now = Date.now()): HealthProblem[] {
  const services = health?.services ?? [];
  const at = (id: string) => `/admin/health#health-${id}`;
  const problems: HealthProblem[] = [];
  for (const s of services) {
    if (s.status === "DOWN") {
      problems.push({ key: s.id, tone: "destructive", to: at(s.id),
        line: `${s.name} isn't working${since((s as { since?: string }).since)}.` });   // rtl-ok: Clubroom's own row names (ops), never a person's
    }
  }
  const app = (ops as { fortyTwoApp?: FortyTwoApp | null } | undefined)?.fortyTwoApp;
  if (app?.state === "REFUSED") {
    problems.push({ key: "42-app", tone: "destructive", to: "/admin/health", line: "Log in with 42 isn't working: 42 is refusing Clubroom's app." });
  } else if (app?.state === "DOWN") {
    problems.push({ key: "42-app", tone: "destructive", to: "/admin/health", line: `Log in with 42 isn't working: 42 isn't answering${since(app.since)}.` });
  }
  for (const s of services) {
    if (s.status !== "DEGRADED") continue;
    problems.push({ key: s.id, tone: "warning", to: at(s.id),
      line: s.reason === CANT_CHECK ? `We can't check ${s.name} right now.` : `${s.name} is slower than usual${since((s as { since?: string }).since)}.` });   // rtl-ok: row names
  }
  if (ops) {
    const older = (iso: string | undefined, ms: number) => !!iso && now - new Date(iso).getTime() > ms;
    const stuck = (ops.outbox ?? []).filter((l) => older(l.oldest, STUCK_AFTER_MS))
      .map((l) => l.oldest!).sort()[0];
    if (stuck) problems.push({ key: "jobs", tone: "warning", to: "/admin/health#background", line: `Background work is late${since(stuck)}.` });
    const failed = ops.emails?.failed ?? 0;
    if (failed) problems.push({ key: "emails", tone: "warning", to: "/admin/health#background",
      line: failed === 1 ? "1 email couldn't be sent." : `${failed} emails couldn't be sent.` });
    const tickets = ops.tickets;
    if (older(tickets?.oldestUnsent, TRACKER_LATE_MS) || older(tickets?.lastRead, TRACKER_LATE_MS)) {
      problems.push({ key: "tracker", tone: "warning", to: "/admin/health#background", line: "Help requests aren't reaching the issue tracker." });
    }
  }
  return problems;
}

/** Overview's look at Health (the rail's own query, every 30 s): the problems, when it was checked, and whether it failed. */
export function useHealthProblems() {
  const health = useQuery({
    queryKey: ["admin", "platform-health", "frame"],
    queryFn: async () => (await api.GET("/api/admin/platform/health" as never)).data as unknown as PlatformHealth,
    refetchInterval: 30_000,
  });
  const ops = useOps();
  return {
    problems: healthProblems(health.data, ops.data),
    checkedAt: health.data?.checkedAt,
    pending: health.isPending || ops.isPending,
    failed: (health.isError && !health.data) || (ops.isError && !ops.data),
    retrying: health.isFetching || ops.isFetching,
    retry: () => { if (health.isError) void health.refetch(); if (ops.isError) void ops.refetch(); },
  };
}
