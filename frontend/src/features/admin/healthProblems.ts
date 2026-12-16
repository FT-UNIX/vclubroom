import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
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

/** #1388: the rows whose names are plural ("Pictures and files"), so each line gets its verb. */
const PLURAL = new Set(["clubs", "live-updates", "pictures", "notifications", "public-pages"]);
const isnt = (id: string) => PLURAL.has(id) ? "aren't" : "isn't";
const is = (id: string) => PLURAL.has(id) ? "are" : "is";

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
        line: `${s.name} ${isnt(s.id)} working${since((s as { since?: string }).since)}.` });   // rtl-ok: Clubroom's own row names (ops), never a person's
    }
  }
  const app = (ops as { fortyTwoApp?: FortyTwoApp | null } | undefined)?.fortyTwoApp;
  if (app?.state === "REFUSED") {
    // AR-1b, admin-console.md:135: until Settings › 42 app exists (#1361), its row on Health; logging in with 42 is the
    // Signing in row's (Health has no row of its own for the 42 app yet)
    problems.push({ key: "42-app", tone: "destructive", to: at("signing-in"), line: "Log in with 42 isn't working: 42 is refusing Clubroom's app." });
  } else if (app?.state === "DOWN") {
    problems.push({ key: "42-app", tone: "destructive", to: "/admin/health", line: `Log in with 42 isn't working: 42 isn't answering${since(app.since)}.` });
  }
  for (const s of services) {
    if (s.status !== "DEGRADED") continue;
    problems.push({ key: s.id, tone: "warning", to: at(s.id),
      // AR-1b's words for Partly working: "Notifications are late (since 13:50)."
      line: s.reason === CANT_CHECK ? `We can't check ${s.name} right now.` : `${s.name} ${is(s.id)} late${since((s as { since?: string }).since)}.` });   // rtl-ok: row names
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

/**
 * Overview's look at Health (the rail's own query, every 15 s, UXW-62): the problems, when it was checked, and whether it
 * failed. Try again is busy only for its own press (#1388), never for the check that runs by itself.
 */
export function useHealthProblems() {
  const health = useQuery({
    queryKey: ["admin", "platform-health", "frame"],
    queryFn: async () => (await api.GET("/api/admin/platform/health" as never)).data as unknown as PlatformHealth,
    refetchInterval: 15_000,
  });
  const ops = useOps();
  const [retrying, setRetrying] = useState(false);
  return {
    problems: healthProblems(health.data, ops.data),
    checkedAt: health.data?.checkedAt,
    pending: health.isPending || ops.isPending,
    failed: (health.isError && !health.data) || (ops.isError && !ops.data),
    retrying,
    retry: () => {
      if (retrying) return;
      setRetrying(true);
      void Promise.all([health.isError && health.refetch(), ops.isError && ops.refetch()]).finally(() => setRetrying(false));
    },
  };
}
