import { ScrollTextIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { useState } from "react";
import { Link } from "@/shared/navigation";
import { formatDateTime, formatWeekdayDay, fromLisbonInput, lisbonDay } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useSearchParams } from "@/shared/navigation";
import { type AuditEntry, type AuditFilters, useAuditActions, useAuditActors, useAuditLog, usePeopleNames } from "./api";
import { ErrorState } from "@/shared/ui/ErrorState";
import { ChoiceSelect } from "@/shared/ui/select";
import { Loading } from "@/shared/ui/Loading";

/**
 * AL-1 (#1679, admin-console.md:122): every action the backends record has its label, in the rows and the Action filter
 * alike; never the code turned into words. A new action ships with its label (auditActions.test.ts checks).
 */
/** #1603: entries Clubroom's own setup wrote (the nil actor); the API also names it as actorLabel. */
const SETUP_ACTOR = "00000000-0000-0000-0000-000000000000";
const SETUP_LABEL = "Clubroom setup";

export const WORDS: Record<string, string> = {
  // AL-1, the design lead's table
  ACCESS_RESTORED: "Access restored",
  ACCOUNT_MERGED: "Accounts merged",
  APP_TRUSTED: "App marked as Verified",
  APP_UNTRUSTED: "Verified removed from an app",
  CAMPUS_GROUP_CREATED: "Campus group created",
  CAMPUS_GROUP_UPDATED: "Campus group changed",
  CAMPUS_GROUP_DELETED: "Campus group deleted",
  CLUB_APPROVED: "Club approved",
  CLUB_ARCHIVED: "Club archived",
  CLUB_RESTORED: "Club restored",
  CLUB_REVIVED: "Club revived",
  CLUB_MEMBER_REMOVED: "Removed from a club",
  CLUB_MEMBER_BLOCKED: "Blocked from a club",
  CLUB_MEMBER_UNBLOCKED: "Unblocked from a club",
  CLUB_OWNER_ADDED: "Made a club owner",
  CLUB_OWNER_REMOVED: "Club owner removed",
  CLUBROOM_NAME_RECLAIMED: "Clubroom name given back to its 42 student",
  COMMUNITY_MODERATOR_APPOINTED: "Made a Community moderator",
  COMMUNITY_MODERATOR_DISMISSED: "Community moderator removed",
  COMMUNITY_POST_REMOVED: "Community post removed",
  COMMUNITY_TOPIC_CREATED: "Community topic created",
  COMMUNITY_TOPIC_UPDATED: "Community topic changed",
  EMOJI_ADDED: "Emoji added",
  EMOJI_REMOVED: "Emoji removed",
  FORTY_TWO_NO_PRIMARY_CAMPUS: "42 login with no main campus",
  PROFILE_PICTURE_REMOVED: "Profile picture removed",
  // a report decision is recorded as REPORT_{outcome}: ACTIONED (AL-1's "handled") or DISMISSED
  REPORT_ACTIONED: "Report handled",
  REPORT_DISMISSED: "Report dismissed",
  // recorded but not in the table yet: drafted in its style (TO REVIEW)
  ADMIN_SETUP_ACCOUNT: "First admin's account set up",
  COMMUNITY_POST_RESTORED: "Community post restored",
  ROOM_MESSAGE_RESTORED: "Community chat message restored",
  INVITE_LINK_REVOKED: "Invite link turned off",
  // earlier labels (AU-6, AC-12)
  FT_LOGINS_HIDDEN: "42 logins hidden on profiles",
  FT_LOGINS_SHOWN: "42 logins shown on profiles",
  USER_42_EXPECTED: "Waiting for a 42 login",
  USER_42_EXPECTATION_CLEARED: "No longer waiting for a 42 login",
  USER_42_LOGIN_VISIBILITY_CHANGED: "42 login shown or hidden",
  USER_UPDATED: "Account role or status changed",
  USER_TWO_FACTOR_RESET: "Two-factor login turned off",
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
  // AC-12 (#1251)
  ADMIN_GRANTED: "Made an admin",
  ADMIN_REMOVED: "Admin rights removed",
  ACCOUNT_DISABLED: "Account disabled",
  ACCOUNT_ENABLED: "Account enabled",
  // #1669 W-3 (AL-1): the Clubroom team's pin
  COMMUNITY_POST_TEAM_PINNED: "Pinned to the top of Community",
  COMMUNITY_POST_TEAM_UNPINNED: "Unpinned from the top of Community",
  // #1226 (AL-1, 2026-12-16): run from the deletion runbook, never a button (AW-9, U-164 A)
  USER_DELETED: "Account deleted",
};

function describe(action?: string, details?: Record<string, unknown>) {
  // AC-12: disabling an admin removes their rights too (U-242), and the entry says both
  if (action === "ADMIN_REMOVED" && String(details?.withDisable) === "true") return "Admin rights removed, account disabled";
  if (action === "COMMUNITY_POST_TEAM_PINNED" && String(details?.restored) === "true") return "Pin put back";   // the 10 s undo
  if (action && WORDS[action]) return WORDS[action];
  return "Other change";                          // AL-1: never the code turned into words (the guard keeps this unreached)
}

/**
 * #1226 (AL-1): "Ana Faria deleted an account on request (Help request T-142) · Deleted account". The entry never
 * carries the old name (targetLabel is always "Deleted account"); the reference shows only when details carry a
 * ticketNumber (a positive integer).
 */
function DeletedRow({ actor, details }: { actor: string; details?: Record<string, unknown> }) {
  const reference = details?.ticketNumber;
  const shown = typeof reference === "number" && Number.isInteger(reference) && reference > 0 ? ` (Help request T-${reference})` : "";   // HS-6, WQ-7: a help request is T-142; "#142" is the tracker's own number
  return (
    <span>
      <span className="font-medium">{actor}</span> deleted an account on request{shown}{" · "}<span>Deleted account</span>
    </span>
  );
}

/** Where a target still lives in the app, when it has a page. */
function linkFor(entry: AuditEntry): string | null {
  switch (entry.targetType) {
    case "COMMUNITY_POST": return `/community/posts/${entry.targetId}`;
    default: return null;
  }
}

function Details({ action, details }: { action?: string; details?: Record<string, unknown> }) {
  // #1669 (AL-1): a team pin says until when, as a day, and nothing else
  if (action === "COMMUNITY_POST_TEAM_PINNED") {
    const until = typeof details?.until === "string" ? details.until : null;
    return until ? <p className="mt-1 text-xs text-muted-foreground">Until: {formatWeekdayDay(until)}</p> : null;
  }
  // AL-2 (#1679): only the fields a person reads, labelled; never raw keys, flags or ids
  const shown = DETAIL_LABELS.flatMap(([key, label]) => {
    const value = details?.[key];
    return typeof value === "string" && value.trim() ? [[label, value] as const] : [];
  });
  if (!shown.length) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
      {shown.map(([label, value]) => <div key={label}><dt className="inline">{label}: </dt><dd dir="auto" className="inline break-words">{value}</dd></div>)}
    </dl>
  );
}

/** AL-2: the details shown, in this order, by their label. */
const DETAIL_LABELS: [string, string][] = [
  ["reason", "Reason"], ["note", "Note"], ["from", "From"], ["to", "To"], ["newName", "To"],   // a rename's new name (TO REVIEW)
  ["clubName", "Club"], ["club", "Club"],
];

/** AL-2: a person's name, "Deleted account" once the names are in and theirs isn't (gone), "…" until then. */
function nameOf(names: Map<string, string> | undefined, id: string): string {
  if (!names) return "…";
  return names.get(id) || "Deleted account";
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
  // #1603: the one-off setup migration acts as the nil id; it's no person to look up
  const { data: names } = usePeopleNames([...entries.map((e) => e.actorId ?? ""), ...actors, person ?? ""].filter((id) => !!id && id !== SETUP_ACTOR));
  const set = (patch: AuditFilters) => setFilters((f) => ({ ...f, ...patch }));
  const filtered = Object.values(filters).some(Boolean);
  const clearFilters = () => {
    setFilters({});
    if (person) { params.delete("person"); setParams(params, { replace: true }); }
  };

  return (
    <>
      <PageHeader title={person ? `Audit log · ${isolate(names?.get(person) ?? "…")}` : "Audit log"} level={2}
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
                      options={[{ value: "", label: "Every admin" }, ...actors.map((id) => ({ value: id, label: id === SETUP_ACTOR ? SETUP_LABEL : nameOf(names, id) }))]} />
        {/* AD-6 (#1803): label and field wrap, never wider than the screen at 200%. AD-4 (#1430): days in Lisbon, as the log's times are, not the device's; the fields show what's applied */}
        <label className="flex max-w-full flex-wrap items-center gap-1">From
          <Input type="date" aria-label="From" className="h-11 w-36 max-w-full min-w-0 sm:h-8" value={filters.from ? lisbonDay(filters.from) : ""}
                 onChange={(e) => set({ from: e.target.value ? dayStart(e.target.value) : undefined })} />
        </label>
        <label className="flex max-w-full flex-wrap items-center gap-1">To
          <Input type="date" aria-label="To" className="h-11 w-36 max-w-full min-w-0 sm:h-8" value={filters.to ? lisbonDay(filters.to) : ""}
                 onChange={(e) => set({ to: e.target.value ? dayEnd(e.target.value) : undefined })} />
        </label>
      </div>
      {isPending ? <Loading label="Loading the audit log…"><Skeleton className="h-40" /></Loading> : isError && !data ? (
        <ErrorState what="the audit log" onRetry={refetch} retrying={isRefetching} />
      ) : entries.length === 0 && (filtered || person) ? (
        // AD-3 (#1430): the filters hid everything, not an empty log
        <EmptyState icon={ScrollTextIcon} title="Nothing matches these filters."
                    action={<Button variant="outline" onClick={clearFilters}>Clear filters</Button>} />
      ) : entries.length === 0 ? (
        <EmptyState icon={ScrollTextIcon} title="Nothing recorded" description="Admin actions show up here as they happen." />
      ) : (
        <div className="space-y-4">
          <ul aria-label="Audit log" className="divide-y rounded-xl border">
            {entries.map((entry) => {
              // AD-5 (#1430): what's gone has no name to show and no page to open: "a deleted club", never an id
              const link = entry.targetLabel ? linkFor(entry) : undefined;
              const target = entry.targetLabel || goneWords(entry.targetType);
              const actor = entry.actorLabel ?? (entry.actorId === SETUP_ACTOR ? SETUP_LABEL : nameOf(names, entry.actorId ?? ""));
              return (
                <li key={entry.id} className="p-3 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    {entry.action === "USER_DELETED" ? <DeletedRow actor={actor} details={entry.details as Record<string, unknown> | undefined} /> : (
                    <span>
                      <span className="font-medium">{actor}</span>
                      {" · "}{describe(entry.action, entry.details as Record<string, unknown> | undefined)}{" · "}
                      {link ? <Link to={link} className="text-link underline underline-offset-4">{target}</Link> : <span>{target}</span>}
                    </span>
                    )}
                    <time dateTime={entry.at} className="text-xs text-muted-foreground">{entry.at ? formatDateTime(entry.at) : ""}</time>
                  </div>
                  <Details action={entry.action} details={entry.details as Record<string, unknown> | undefined} />
                </li>
              );
            })}
          </ul>
          {hasNextPage && (
            <Button variant="outline" onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }} aria-disabled={isFetchingNextPage || undefined}>
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** AD-5: a target that no longer has a name. */
function goneWords(type: string | undefined): string {
  if (type === "CLUB") return "a deleted club";
  if (type === "USER" || type === "PERSON") return "a deleted person";
  return type ? `a deleted ${type.toLowerCase().replaceAll("_", " ")}` : "something deleted";
}

/** AD-4: the first and the last moment of a Lisbon calendar day ("2026-12-08"), as instants. */
function dayStart(day: string): string {
  return fromLisbonInput(`${day}T00:00`);
}
function dayEnd(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, date! + 1)).toISOString().slice(0, 10);
  return new Date(Date.parse(fromLisbonInput(`${next}T00:00`)) - 1).toISOString();
}
