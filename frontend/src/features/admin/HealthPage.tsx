import { TriangleAlertIcon } from "lucide-react";
import { useJumpToHash } from "@/shared/lib/useJumpToHash";
import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { ServiceStateLabel } from "@/features/platform";
import { formatTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { ErrorState } from "@/shared/ui/ErrorState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { type HealthInstance, type HealthService, usePlatformHealth } from "./api";
import { OpsCard } from "./OpsCard";
import { Loading } from "@/shared/ui/Loading";
import { isolate } from "@/shared/lib/bidi";

/**
 * /admin/health (E34-S06, E61-S14 SP-3): one table per service in the public page's order, one row per instance, with
 * the same state words and shapes; then the background jobs, emails and issue tracker (E15-S04). Every 15 s unless
 * paused. No graphs in v1.
 */
export function HealthPage() {
  const [paused, setPaused] = useState(false);
  const { data, isPending, isError, refetch, isRefetching } = usePlatformHealth(paused);
  // HO-1 (#1388, UXW-60): Overview's lines open their row (#health-{id}, #background), scrolled to and focused
  useJumpToHash(!!data, "health-", (data?.services ?? []).map((service) => `health-${service.id}`));
  return (
    <>
      <PageHeader title="Health" description="Each service and the processes behind it, then background jobs, emails and the issue tracker." />
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>{data?.checkedAt ? <>Checked at <span className="font-mono text-xs tabular-nums">{formatTime(data.checkedAt)}</span>. {paused ? "Paused." : "Every 15 seconds."}</> : " "}</span>
          <label className="flex items-center gap-2">
            <Switch checked={paused} onCheckedChange={setPaused} />
            Pause refresh
          </label>
        </div>
        {/* HE-2 (#1064): a refresh that fails after a first success says so, so a dead backend never looks healthy */}
        {isError && data && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-ink">
            <span>Couldn't refresh. Showing what was checked at {formatTime(data.checkedAt)}.</span>
            <Button variant="outline" size="sm" busy={isRefetching} onClick={() => void refetch()}>{isRefetching ? "Trying again…" : "Try again"}</Button>
          </div>
        )}
        {isPending ? <Loading label="Loading health checks…"><Skeleton className="h-64" /></Loading> : isError && !data ? (
          <ErrorState what="the platform's health" onRetry={refetch} retrying={isRefetching} />
        ) : data && (
          <>
            {data.deploy && (
              <p className="rounded-lg border border-link/40 bg-card p-3 text-sm text-link">
                Deploying{data.deploy.version ? <> <span className="font-mono text-xs">{data.deploy.version}</span></> : null} since {formatTime(data.deploy.since)}.
              </p>
            )}
            {data.services.map((service) => <ServiceTable key={service.id} service={service} now={Date.parse(data.checkedAt)} />)}
          </>
        )}
        <OpsCard />
      </div>
    </>
  );
}

function ServiceTable({ service, now }: { service: HealthService; now: number }) {
  const instances = service.instances ?? [];
  const onNewest = instances.filter((i) => i.version === service.newestVersion).length;
  const rolling = instances.length > 0 && onNewest < instances.length;
  const signals = signalLines(service);
  return (
    <section aria-labelledby={`health-${service.id}`} className="rounded-xl border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 id={`health-${service.id}`} className="font-semibold">{service.name}</h2>
          {rolling && (
            <p className="text-sm text-link">
              Updating: {onNewest} of {instances.length} instances on <span className="font-mono text-xs">{service.newestVersion}</span>
            </p>
          )}
          {service.reason && <p className="text-sm text-muted-foreground">{service.reason}</p>}
        </div>
        <ServiceStateLabel state={service.status} />
      </header>
      {signals.length > 0 && (
        <dl className="flex flex-wrap gap-x-6 gap-y-1 border-b px-4 py-2 text-sm">
          {signals.map(([label, value, warn]) => (
            <div key={label} className="flex gap-1.5">
              <dt className="text-muted-foreground">{label}</dt>
              {/* G-6/G-8: a value that needs a look has an icon too, never colour alone */}
              <dd className={cn("flex items-center gap-1 font-mono text-xs leading-5 tabular-nums", warn && "text-warning-ink")}>
                {warn && <TriangleAlertIcon aria-hidden="true" className="size-3.5" />}{value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {instances.length > 0 && (
        // PH-2 (#1360): a scroll region the keyboard can reach
        <div tabIndex={0} role="region" aria-label={`${isolate(service.name)} instances`} className="overflow-x-auto rounded outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
          <table className="w-full min-w-[44rem] table-fixed text-sm">
            {/* the same columns in every service's table, so they line up down the page */}
            <colgroup><col className="w-[23%]" /><col className="w-[14%]" /><col className="w-[22%]" /><col className="w-[9%]" /><col className="w-[21%]" /><col className="w-[11%]" /></colgroup>
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">Instance</th>
                <th scope="col" className="px-2 py-2 font-medium">State</th>
                <th scope="col" className="px-2 py-2 font-medium">Version</th>
                <th scope="col" className="px-2 py-2 font-medium">Up for</th>
                <th scope="col" className="px-2 py-2 font-medium">Memory</th>
                <th scope="col" className="px-4 py-2 text-right font-medium whitespace-nowrap">Last check</th>
              </tr>
            </thead>
            <tbody className="divide-y border-t">
              {instances.map((i) => <InstanceRow key={i.instance} instance={i} now={now} />)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function InstanceRow({ instance: i, now }: { instance: HealthInstance; now: number }) {
  const used = i.memory?.used ?? null;
  const limit = i.memory?.limit ?? null;
  const share = used != null && limit ? used / limit : null;
  const beat = i.lastBeat ? Math.max(0, Math.round((now - Date.parse(i.lastBeat)) / 1000)) : null;
  return (
    <tr>
      <th scope="row" className="px-4 py-2 text-left font-normal">
        <span className="font-mono text-xs">{i.instance}</span>
        {i.roles.length > 0 && <span className="ml-2 text-xs text-muted-foreground">{i.roles.join(", ")}</span>}
      </th>
      <td className="px-2 py-2"><ServiceStateLabel state={i.status} /></td>
      <td className="px-2 py-2">
        <span className="font-mono text-xs">{[i.version, i.revision?.slice(0, 7)].filter(Boolean).join(" · ") || "None"}</span>
        {i.previousVersion && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs whitespace-nowrap text-muted-foreground">Previous version</span>}
      </td>
      <td className="px-2 py-2 font-mono text-xs tabular-nums whitespace-nowrap">{i.startedAt ? upFor(now - Date.parse(i.startedAt)) : "None"}</td>
      <td className="px-2 py-2">
        {used == null ? "None" : (
          <span className="flex items-center gap-2">
            <span className="font-mono text-xs tabular-nums whitespace-nowrap">{mb(used)}{limit ? ` / ${mb(limit)}` : ""}</span>
            {share != null && (
              <span aria-hidden="true" className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted">
                <span className={cn("block h-full rounded-full", share > 0.8 ? "bg-warning" : "bg-live")} style={{ width: `${Math.min(100, share * 100)}%` }} />
              </span>
            )}
            {/* G-8 (#1612, status-page.md:75): the share as text, and over 80% an icon too, so it's never colour alone */}
            {share != null && (
              <span className="flex items-center gap-1 text-xs whitespace-nowrap">
                {share > 0.8 && <TriangleAlertIcon aria-hidden="true" className="size-3.5 text-warning" />}
                {Math.round(share * 100)}% used
              </span>
            )}
          </span>
        )}
      </td>
      <td className="px-4 py-2 text-right font-mono text-xs tabular-nums whitespace-nowrap">{beat == null ? "None" : `${beat} s ago`}</td>
    </tr>
  );
}

/** "2 d 4 h", "3 h 12 min", "4 min", "12 s". */
export function upFor(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min`;
  return `${s} s`;
}

const mb = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);
const secs = (v: unknown) => (typeof v === "number" ? (v >= 120 ? `${Math.round(v / 60)} min` : `${Math.round(v)} s`) : null);

/** A service's own numbers (SP-3): label, value, and whether it needs a look. Missing values are left out. */
function signalLines(service: HealthService): [string, string, boolean][] {
  const s = service.signals ?? {};
  const n = (k: string) => (typeof s[k] === "number" ? (s[k] as number) : null);
  const out: [string, string | null, boolean][] = [];
  switch (service.id) {
    case "live-updates":
      out.push(["Open connections", n("openConnections")?.toString() ?? null, false]);
      break;
    case "notifications":
      out.push(["Backlog", n("backlog") == null ? null : `${n("backlog")}${n("oldestSeconds") != null ? `, oldest ${secs(n("oldestSeconds"))}` : ""}`, (n("oldestSeconds") ?? 0) > 120]);
      out.push(["Failed in the last hour", n("failedLastHour")?.toString() ?? null, (n("failedLastHour") ?? 0) > 0]);
      out.push(["Emails given up", n("emailsGivenUp")?.toString() ?? null, (n("emailsGivenUp") ?? 0) > 0]);
      // G-6 (#1612, status-page.md:79): the share of pushes the push services took in the last hour; under 90% needs a look
      out.push(["Pushes accepted (last hour)", n("pushesAcceptedShare") == null ? null : `${Math.round(n("pushesAcceptedShare")! * 100)}%`,
        (n("pushesAcceptedShare") ?? 1) < 0.9]);
      break;
    case "pictures":
      out.push(["Storage", typeof s.storageReachable === "boolean" ? (s.storageReachable ? "reachable" : "unreachable") : null, s.storageReachable === false]);
      out.push(["Oldest pending upload", secs(n("oldestPendingUploadSeconds")), false]);
      break;
    case "database": {
      const used = n("connections"), max = n("maxConnections");
      out.push(["Connections", used == null ? null : `${used}${max != null ? ` / ${max}` : ""}`, max != null && used != null && used / max > 0.8]);
      out.push(["Replication lag", secs(n("replicationLagSeconds")), (n("replicationLagSeconds") ?? 0) > 30]);
      break;
    }
  }
  return out.filter((line): line is [string, string, boolean] => line[1] != null);
}

