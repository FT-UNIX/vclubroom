import { Link } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { formatTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type PublicStatus, type ServiceState, usePublicStatus } from "./api";
import { ServiceStateLabel, STATE_TONE, STATE_WORD } from "./ServiceState";

type Row = NonNullable<PublicStatus["services"]>[number];

/** SP-2: the summary at the top, the worst row's. An update must never read as an outage. */
const SUMMARY: Record<ServiceState, string> = {
  OPERATIONAL: "Everything is working.",
  UPDATING: "We're updating Clubroom. Some things may pause for a minute.",
  DEGRADED: "Some things are slow or not working. Everything else works.",
  DOWN: "Clubroom isn't working right now. The team is on it.",
};
/** A row down while signing in and the core still work: it mustn't claim the whole site is down (SP-2, review). */
const SOME_DOWN = "Some things aren't working. Everything else works.";
const CORE = ["signing-in", "clubs"];

/** SP-1: the groups, and the line under each row saying what you'd notice if it broke. */
const GROUPS = [{ id: "clubroom", title: "In Clubroom" }, { id: "outside", title: "Outside Clubroom" }];
const WHAT: Record<string, string> = {
  "signing-in": "Logging in with 42 or a password",
  clubs: "Loading and saving everything you see",
  "live-updates": "New messages, typing and who's online appear without refreshing",
  pictures: "Uploading and showing pictures and attachments",
  notifications: "The bell, emails and phone notifications",
  "public-pages": "Calendar subscriptions and club pages for people who aren't logged in",
  tickets: "Sending tickets and feedback",
};

/** A row's own line when it isn't working: the backend's reason, else the state's default. */
function reasonOf(row: Row): string | null {
  if (row.status === "OPERATIONAL" || !row.status) return null;
  if (row.status === "UPDATING") return "Back in a minute or two.";
  return row.reason || (row.status === "DOWN" ? "The team is on it." : "Slower than usual.");
}

/** A row checked more than this before the page's check says when it last was. */
const STALE_MS = 60_000;

/**
 * /status (E19-S02, E61-S14): one row per thing people do, in two groups, each with a word, a shape and a colour.
 * Asked again every 30 s; the summary is announced only when it changes.
 */
export function StatusPage() {
  const { data, isPending, isError } = usePublicStatus();
  const { data: me } = useMe();
  // only the rows the status knows the place of (older backends also send ungrouped ones)
  const rows = (data?.services ?? []).filter((s) => s.group);
  const pageChecked = data?.checkedAt ? Date.parse(data.checkedAt) : NaN;
  const coreDown = rows.some((r) => CORE.includes(r.id ?? "") && r.status === "DOWN");
  const someDown = data?.status === "DOWN" && !coreDown && rows.length > 0;
  const summary = someDown ? SOME_DOWN : data?.status ? SUMMARY[data.status] : "";
  return (
    <>
      <PageHeader title="Status" description="Whether each part of Clubroom works." />
      <div className="max-w-2xl space-y-5">
        {isPending && <Skeleton className="h-48" />}
        {isError && !data && (
          <p role="alert" className="rounded-lg border border-destructive/40 p-4 text-sm">
            Clubroom isn't answering. It may be down, or your connection may be.
          </p>
        )}
        {data?.status && (
          <>
            {/* role=status: screen readers say it when its text changes, not on every refresh */}
            <p role="status" className={cn("flex flex-col gap-1.5 rounded-lg border bg-card p-4 font-medium sm:flex-row sm:items-center sm:gap-3",
                                          data.status === "DOWN" && "border-destructive/50",
                                          data.status === "DEGRADED" && "border-amber-500/50",
                                          data.status === "UPDATING" && "border-link/40")}>
              <ServiceStateLabel state={data.status} word={someDown ? "Partly down" : undefined} className="self-start sm:self-auto [&>svg]:size-5" />
              <span className={cn(data.status === "UPDATING" && STATE_TONE.UPDATING)}>{summary}</span>
            </p>
            {GROUPS.map((group) => {
              const inGroup = rows.filter((r) => r.group === group.id);
              if (inGroup.length === 0) return null;
              return (
                <section key={group.id} aria-labelledby={`status-${group.id}`} className="space-y-2">
                  <h2 id={`status-${group.id}`} className="text-sm font-semibold text-muted-foreground">{group.title}</h2>
                  <ul className="divide-y rounded-lg border bg-card">
                    {inGroup.map((row) => {
                      const reason = reasonOf(row);
                      const checked = row.checkedAt ? Date.parse(row.checkedAt) : NaN;
                      const stale = !Number.isNaN(checked) && !Number.isNaN(pageChecked) && pageChecked - checked > STALE_MS;
                      return (
                        <li key={row.id} className="flex items-start justify-between gap-3 p-3">
                          <div className="min-w-0">
                            <p className="font-medium">
                              {row.name}
                              {/* read as "Live updates: Updating. Back in a minute or two." */}
                              <span className="sr-only">: {row.status ? STATE_WORD[row.status] : ""}.{reason ? ` ${reason}` : ""}</span>
                            </p>
                            <p aria-hidden="true" className="text-sm text-muted-foreground">{WHAT[row.id ?? ""]}</p>
                            {reason && <p aria-hidden="true" className={cn("mt-1 text-sm", row.status && STATE_TONE[row.status])}>{reason}</p>}
                            {stale && <p className="mt-1 text-xs text-muted-foreground">Last checked {formatTime(row.checkedAt!)}</p>}
                          </div>
                          <ServiceStateLabel state={row.status} className="mt-0.5" hidden />
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
            {data.checkedAt && (
              <p className="text-xs text-muted-foreground">Checked at {formatTime(data.checkedAt)}. Checks again every 30 seconds.</p>
            )}
            {me?.admin && (
              <p className="text-sm">
                <Link to="/admin/health" className="text-link underline-offset-4 hover:underline">Instance details</Link>
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}
