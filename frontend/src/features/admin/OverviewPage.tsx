import { useEffect } from "react";
import { Link } from "@/shared/navigation";
import { useAdminClubContentReports, useAdminReports, useCommunityReports } from "@/features/reports";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { cn } from "@/shared/lib/utils";
import { PageHeader } from "@/shared/ui/PageHeader";
import { useAdminClubs, useOwnerlessClubs, useRevivalRequests } from "./api";
import { useHealthProblems } from "./healthProblems";
import { formatTime } from "@/shared/lib/dates";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EMAIL_NOT_SENT_KEY, resendFailedLine, useMe } from "@/features/auth";
import { api } from "@/shared/api/client";

type Count = {
  key: string;
  queries: { isPending: boolean; isError: boolean; isFetching: boolean; refetch: () => unknown }[];
  n: number;
  one: string;
  many: string;
  /** "Couldn't check {what}." */
  what: string;
  to: string;
};

/**
 * /admin, the Overview (E34-S06, U-10): only what needs an admin now, each card leading to where it gets done. When
 * nothing waits, it says so.
 */
export function OverviewPage() {
  const approvals = useAdminClubs("PENDING_APPROVAL");
  const revivals = useRevivalRequests();
  const clubReports = useAdminClubContentReports();
  const peopleReports = useAdminReports();
  const communityReports = useCommunityReports();
  const ownerless = useOwnerlessClubs();
  const health = useHealthProblems();
  useLineBack(health.problems.length);                            // UXW-60: Back from Health lands on the line it opened

  // R8J-1 (#1215): a count that hasn't loaded, or failed, is never taken for 0. R8J-3: every open report on
  // Admin › Reports counts, club content and people or direct messages alike.
  const counts: Count[] = [
    { key: "approvals", queries: [approvals], n: approvals.data?.totalElements ?? 0, one: "club to approve", many: "clubs to approve", what: "approvals", to: "/admin/approvals" },
    { key: "revivals", queries: [revivals], n: revivals.data?.totalElements ?? 0, one: "revival request", many: "revival requests", what: "revival requests", to: "/admin/revivals" },
    { key: "reports", queries: [clubReports, peopleReports], one: "open report", many: "open reports", what: "reports", to: "/admin/reports",
      n: (clubReports.data?.totalElements ?? clubReports.data?.items?.length ?? 0) + (peopleReports.data?.length ?? 0) },
    // Everything the admin can act on: the Community's reports too, decided on Community moderation
    { key: "community", queries: [communityReports], n: communityReports.data?.length ?? 0, one: "Community report", many: "Community reports",
      what: "Community reports", to: "/community/reports" },
    { key: "ownerless", queries: [ownerless], n: ownerless.data?.items?.length ?? 0, one: "club with no owner", many: "clubs with no owner", what: "clubs with no owner", to: "/admin/clubs?ownerless=1" },
  ];
  const loading = counts.some((c) => c.queries.some((q) => q.isPending));
  const failed = counts.filter((c) => c.queries.some((q) => q.isError));
  const shown = counts.filter((c) => !c.queries.some((q) => q.isPending || q.isError) && c.n > 0);
  // HO-1 (#1388): "All caught up" never while Clubroom has a problem, or while its health is unknown
  const allClear = !loading && failed.length === 0 && shown.length === 0 && !health.pending && !health.failed && health.problems.length === 0;
  const checked = health.checkedAt && <p className="mt-2 text-xs text-muted-foreground">Checked at <span className="font-mono tabular-nums">{formatTime(health.checkedAt)}</span>.</p>;

  return (
    <>
      <PageHeader title="Needs you" />
      <YourAccountSetup />
      {/* HO-1/HO-2 (#1388, AR-1b): Clubroom's own problems first, worst first, each naming its row and opening it */}
      {health.problems.length > 0 && (
        <section aria-label="Clubroom's problems" className="mb-4">
          <ul className="space-y-2">
            {health.problems.map((p) => (
              <li key={p.key}>
                <Link to={p.to} data-health-line={p.key} onClick={() => rememberLine(p.key)} className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 font-semibold",   // AD-1 (#1803): wraps at 200%
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",   // DP-1 (#1822): the app's 2 px ring
                  p.tone === "destructive" ? "border-destructive/40 bg-destructive/5 text-destructive-ink" : "border-warning/40 bg-warning/5 text-warning-ink")}>
                  {p.line} <span className="shrink-0 text-sm underline">Open Health</span>
                </Link>
              </li>
            ))}
          </ul>
          {checked}
        </section>
      )}
      {health.failed && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed p-4 text-sm">
          <span>Couldn't check Clubroom's health.</span>
          <Button variant="outline" size="sm" busy={health.retrying} onClick={health.retry}>
            {health.retrying ? "Trying again…" : "Try again"}
          </Button>
        </div>
      )}
      <p role="status" className="sr-only">{loading ? "Checking what needs you…" : ""}</p>
      {allClear ? (
        <div>
          <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground">Nothing waits for you. All caught up.</p>
          {checked}
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {counts.map((c) => {
            if (c.queries.some((q) => q.isPending)) return <li key={c.key}><Skeleton className="h-[88px] rounded-xl" /></li>;
            if (c.queries.some((q) => q.isError)) {
              const retrying = c.queries.some((q) => q.isFetching);
              return (
                <li key={c.key} role="alert" className="flex h-full flex-col justify-between gap-2 rounded-xl border border-dashed p-4 text-sm">
                  <span>Couldn't check {c.what}.</span>
                  {/* HF-5 (PT-30): stays focusable while it tries */}
                  <Button variant="outline" size="sm" aria-disabled={retrying || undefined} onClick={() => { if (!retrying) c.queries.forEach((q) => { if (q.isError) void q.refetch(); }); }}>
                    {retrying ? "Trying again…" : "Try again"}
                  </Button>
                </li>
              );
            }
            if (c.n === 0) return null;
            return (
              <li key={c.key}>
                <Link to={c.to} className={cn("block h-full rounded-xl border bg-card p-4 hover:bg-muted/50")}>
                  <span className="block font-display text-[2.75rem] leading-none">{c.n}</span>
                  <span className="block text-sm font-semibold">{c.n === 1 ? c.one : c.many}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-6 text-sm text-muted-foreground">
        Every admin action is in the <Link to="/admin/audit" className="text-link underline">Audit log</Link>.
      </p>
    </>
  );
}

/**
 * #1338 (FR-E1): what's left of the admin's own setup. Confirm your email, while it isn't (with Send again, and the
 * mail-settings line when this install couldn't send the link), and, while they're the only admin, the tip that a
 * second admin could reset their two-factor login.
 */
function YourAccountSetup() {
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  const notSent = queryClient.getQueryData<boolean>(EMAIL_NOT_SENT_KEY) === true;
  const resend = useMutation({
    mutationFn: async () => { await api.POST("/api/me/email/confirmation"); },
    onSuccess: () => queryClient.setQueryData(EMAIL_NOT_SENT_KEY, false),
    onError: () => queryClient.setQueryData(EMAIL_NOT_SENT_KEY, true),
  });
  const confirmEmail = !!me?.email && me.emailConfirmed === false;
  if (!confirmEmail && !me?.soleAdmin) return null;
  const failed = (notSent && !resend.isSuccess) || resend.isError;
  return (
    <div className="mb-4 space-y-3">
      {confirmEmail && (
        <section aria-labelledby="confirm-email-heading" className="space-y-2 rounded-xl border p-4">
          <h2 id="confirm-email-heading" className="font-semibold">Confirm your email</h2>
          <p role={failed ? "alert" : undefined} className={cn("text-sm", failed && "text-destructive-ink")}>
            {failed ? resendFailedLine(resend.error, true) : `Check ${me?.email}. We sent a link to confirm it.`}
          </p>
          <Button variant="outline" size="sm" className="max-[480px]:w-full" busy={resend.isPending}
                  onClick={() => { if (!resend.isPending) resend.mutate(); }}>
            {resend.isPending ? "Sending…" : "Send again"}
          </Button>
        </section>
      )}
      {me?.soleAdmin && (
        <p className="text-sm text-muted-foreground">Tip: a second admin can reset your two-factor login if you lose your phone.</p>
      )}
    </div>
  );
}

/** UXW-60 (#1388): the Health line last opened, so Back to Overview puts focus on it again. */
const LINE = "clubroom:overview-health-line";
function rememberLine(key: string) {
  try { sessionStorage.setItem(LINE, key); } catch { /* storage off: Back lands at the top */ }
}
function useLineBack(lines: number) {
  useEffect(() => {
    let key: string | null;
    try { key = sessionStorage.getItem(LINE); } catch { return; }
    if (!key || lines === 0) return;
    const line = document.querySelector<HTMLElement>(`[data-health-line="${CSS.escape(key)}"]`);
    if (!line) return;
    sessionStorage.removeItem(LINE);
    line.focus();
  }, [lines]);
}
