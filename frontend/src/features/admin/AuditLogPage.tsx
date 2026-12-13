import { ScrollTextIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { formatDateTime } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useSearchParams } from "@/shared/navigation";
import { type AuditEntry, type AuditFilters, useAuditActions, useAuditActors, useAuditLog, usePeopleNames } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { ChoiceSelect } from "@/shared/ui/select";

/**
 * AU-6 (#1064): actions whose enum doesn't read as words get their own. Anything else, "CLUB_APPROVED" → "Club
 * approved".
 */
const WORDS: Record<string, string> = {
  FT_LOGINS_HIDDEN: "42 logins hidden on profiles",
  FT_LOGINS_SHOWN: "42 logins shown on profiles",
  USER_42_EXPECTED: "Waiting for a 42 login",
  USER_42_EXPECTATION_CLEARED: "No longer waiting for a 42 login",
  USER_42_LOGIN_VISIBILITY_CHANGED: "42 login shown or hidden",
  USER_UPDATED: "Account role or status changed",
  USER_TWO_FACTOR_RESET: "Second factor reset",
  USER_TOKENS_REVOKED: "Access tokens revoked",
  USER_LABEL_CHANGED: "Account label changed",
  USER_PASSWORD_RESET: "Password reset",
  USER_CREATED: "Local account created",
  CAMPUS_GROUP_MEMBER_ADDED: "Added to a campus group",
  CAMPUS_GROUP_MEMBER_REMOVED: "Removed from a campus group",
  CLUB_REJECTED: "Club turned down",
  CLUB_REVIVAL_REJECTED: "Revival turned down",
  CLUB_REPORT_SENT_TO_ADMINS: "Club report sent to admins",
  ROOM_MESSAGE_REMOVED: "Community chat message removed",
  TEMPORARY_PASSWORD_REMOVED: "Temporary password removed",
  RULES_UPDATED: "Community rules published",
};

function describe(action?: string) {
  if (action && WORDS[action]) return WORDS[action];
  const text = (action ?? "").toLowerCase().replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Where a target still lives in the app, when it has a page. */
function linkFor(entry: AuditEntry): string | null {
  switch (entry.targetType) {
    case "COMMUNITY_POST": return `/community/posts/${entry.targetId}`;
    default: return null;
  }
}

function Details({ details }: { details?: Record<string, unknown> }) {
  const shown = Object.entries(details ?? {}).filter(([, v]) => v !== null && v !== "");
  if (!shown.length) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
      {shown.map(([k, v]) => <div key={k}><dt className="inline">{k}: </dt><dd className="inline break-all">{String(v)}</dd></div>)}
    </dl>
  );
}

/** Admin › Audit log (E35-S02): what admins did, newest first, with filters. Kept for a year. */
export function AuditLogPage() {
  const [params, setParams] = useSearchParams();
  const person = params.get("person") ?? undefined;                    // U-21: from People › See audit log
  const [filters, setFilters] = useState<AuditFilters>({});
  // load-state: filter options; the log itself is guarded
  const { data: actions = [] } = useAuditActions();
  // load-state: filter options
  const { data: actors = [] } = useAuditActors();                       // U-21: every admin, not only those on this page
  const { data, isPending, isError, refetch, isRefetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useAuditLog({ ...filters, target: person });
  const entries = data?.pages.flatMap((p) => p?.items ?? []) ?? [];
  const { data: names } = usePeopleNames([...entries.map((e) => e.actorId ?? ""), ...actors, person ?? ""].filter(Boolean));
  const set = (patch: AuditFilters) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <>
      <PageHeader title={person ? `Audit log · ${names?.get(person) ?? "…"}` : "Audit log"} level={2}
                  description="What admins did: who, what, to what and when. Entries are kept for a year." />
      {person && (
        <p className="mb-3 text-sm">
          <button type="button" className="text-link underline underline-offset-4" onClick={() => { params.delete("person"); setParams(params, { replace: true }); }}>Show everyone</button>
        </p>
      )}
      <div role="group" aria-label="Filters" className="mb-4 flex flex-wrap items-end gap-2 text-sm">
        <ChoiceSelect aria-label="Action" value={filters.action ?? ""} onValueChange={(action) => set({ action: action || undefined })}
                      options={[{ value: "", label: "Every action" }, ...actions.map((a) => ({ value: a, label: describe(a) }))]} />
        <ChoiceSelect aria-label="Admin" value={filters.actor ?? ""} onValueChange={(actor) => set({ actor: actor || undefined })}
                      options={[{ value: "", label: "Every admin" }, ...actors.map((id) => ({ value: id, label: names?.get(id) ?? id }))]} />
        <label className="flex items-center gap-1">From
          <Input type="date" aria-label="From" className="h-8 w-36"
                 onChange={(e) => set({ from: e.target.value ? new Date(`${e.target.value}T00:00:00`).toISOString() : undefined })} />
        </label>
        <label className="flex items-center gap-1">To
          <Input type="date" aria-label="To" className="h-8 w-36"
                 onChange={(e) => set({ to: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : undefined })} />
        </label>
      </div>
      {isPending ? <Skeleton className="h-40" /> : isError && !data ? (
        <ErrorState what="the audit log" onRetry={refetch} retrying={isRefetching} />
      ) : entries.length === 0 ? (
        <EmptyState icon={ScrollTextIcon} title="Nothing recorded" description="Admin actions show up here as they happen." />
      ) : (
        <div className="space-y-4">
          <ul aria-label="Audit log" className="divide-y rounded-xl border">
            {entries.map((entry) => {
              const link = linkFor(entry);
              const target = entry.targetLabel || `${entry.targetType?.toLowerCase().replaceAll("_", " ")} ${entry.targetId}`;
              return (
                <li key={entry.id} className="p-3 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span>
                      <span className="font-medium">{names?.get(entry.actorId ?? "") ?? "An admin"}</span>
                      {" · "}{describe(entry.action)}{" · "}
                      {link ? <Link to={link} className="text-link underline underline-offset-4">{target}</Link> : <span>{target}</span>}
                    </span>
                    <time dateTime={entry.at} className="text-xs text-muted-foreground">{entry.at ? formatDateTime(entry.at) : ""}</time>
                  </div>
                  <Details details={entry.details} />
                </li>
              );
            })}
          </ul>
          {hasNextPage && (
            <Button variant="outline" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
