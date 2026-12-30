import { FlagIcon } from "lucide-react";
import { Link, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatListTime } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useEffect, useRef, useState } from "react";
import { jumpTo } from "@/shared/lib/jumpTo";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { type Report, useDecideReport, useRemoveReported, useRemoveReportedPicture, useSendToAdmins } from "./api";
import { RemoveWithReasonDialog } from "./RemoveWithReasonDialog";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad, type LoadedQuery } from "@/shared/ui/failedLoad";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { isolate, personName } from "@/shared/lib/bidi";
import { RelativeTime } from "@/shared/ui/RelativeTime";

/**
 * RQ-1 (#1448): it's about me, in the screen's words. RQ-1 (#1673): someone else decided it first, or already sent it to
 * the admins: the server's own words (APPROVED_CODES), which name who. Either way the queue is read again.
 */
const DECIDED_ELSEWHERE: Record<string, string> = {
  REPORT_ABOUT_YOU: "This report is about you, so someone else will decide it.",
};
const READ_AGAIN = new Set(["REPORT_ALREADY_HANDLED", "REPORT_ALREADY_SENT", "REPORT_ABOUT_YOU"]);

const REASON: Record<string, string> = { SPAM: "Spam", HARASSMENT: "Harassment", INAPPROPRIATE: "Inappropriate", OTHER: "Other" };
/** #1333 MOD-1, G-7: every open report a row stands for (its group's ids, newest first), or just its own. */
export const reportIdsOf = (r: Report): string[] => r.group?.reportIds?.length ? r.group.reportIds : r.id ? [r.id] : [];

/** MO-13: "3 reports · Spam (2), Harassment (1)", the reasons the most given first. */
function groupLine(group: NonNullable<Report["group"]>): string {
  const reasons = group.reasons.map((g) => `${REASON[g.reason] ?? g.reason} (${g.count})`).join(", ");
  return `${group.reporters} reports · ${reasons}`;
}

/** "14:05" today, "yesterday", "Mon", "3 Dec": when its first report came (MO-13 "Reported first 14:05"). */
const firstAt = (at: string) => { const t = formatListTime(at); return t === "Yesterday" ? "yesterday" : t; };

const WHAT: Record<string, string> = { POST: "Post", COMMENT: "Comment", MESSAGE: "Chat message", USER: "Person", DIRECT_MESSAGE: "Direct message",
  COMMUNITY_POST: "Community post", ROOM_MESSAGE: "Community chat message", EMOJI: "Custom emoji", PROFILE_PICTURE: "Profile picture" };

/** Open reports, newest first: what, by whom it was written, why, and Dismiss / Handled (E25-S02). */
export function ReportQueue({ query, readOnly = false, deepLink = true, record }: {
  query: LoadedQuery & { data: Report[] | undefined; isPending: boolean };
  /** An archived club's queue (CM2-4): read only, nothing to decide. */
  readOnly?: boolean;
  /** #1673: false where the page answers ?report= across several queues (AdminReportsPage) */
  deepLink?: boolean;
  /** AP2-20, AP2-21 (#1125): where a reported author's record is, with the actions this queue's reader has there */
  record?: (login: string) => string;
}) {
  const reports = query.data;
  const decide = useDecideReport();
  const toAdmins = useSendToAdmins();
  const queryClient = useQueryClient();
  const deciding = decide.isPending;
  const [removing, setRemoving] = useState<Report | null>(null);
  const [removingContent, setRemovingContent] = useState<Report | null>(null);
  // NM-3 (#1673): a notice opens the queue at its report (?report={id}): brought into view, marked and focused once
  const [params] = useSearchParams();
  const wanted = deepLink ? params.get("report") : null;
  const [found, setFound] = useState<string | null>(null);
  // G-7: a notice carries the newest id when it was sent; a later report on the same thing joins that row
  if (wanted && found !== wanted && reports?.some((r) => reportIdsOf(r).includes(wanted))) setFound(wanted);
  useEffect(() => {
    const card = found ? document.querySelector<HTMLElement>(`[data-report-ids~="${CSS.escape(found)}"]`) : null;
    if (card) jumpTo(card);
  }, [found]);
  // AD-4 (#1803): a decided report leaves the list, its buttons with it, so focus goes to the report now in its place
  // (or the one before it, when it was the last), and to "No open reports" when none is left
  const box = useRef<HTMLDivElement>(null);
  const focusAt = useRef<number | null>(null);
  const count = reports?.length ?? 0;
  useEffect(() => {
    const at = focusAt.current;
    if (at === null || !box.current) return;
    const rows = [...box.current.querySelectorAll<HTMLElement>("[data-report-ids]")];
    const target = rows[Math.min(at, rows.length - 1)] ?? box.current.querySelector<HTMLElement>("#no-open-reports");
    if (!target) return;
    focusAt.current = null;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
  }, [count]);
  if (query.isPending) return <Skeleton className="h-32" />;
  const failed = failedLoad(query, "the reports");            // IV2-1: never "No open reports" after a failed load
  if (failed) return failed;
  // decided by someone else, or not one this person sees (a report already found and then decided here isn't missing)
  const missing = !!wanted && found !== wanted && !reports?.some((r) => reportIdsOf(r).includes(wanted))
    && <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">This report isn't available.</p>;
  if (!reports?.length) return <div ref={box} className="space-y-3">{missing}<EmptyState icon={FlagIcon} title="No open reports" titleId="no-open-reports" description="When someone reports something, it shows up here." /></div>;
  // AC-9 (#1185): a dismissal tells the reporter no rule was broken, not that it was "dealt with"
  const act = (reportId: string, handled: boolean) => {
    // AE-2 (#1864): where focus goes is set before the call, since the hook's own success rewrites the list first (the
    // last report's "No open reports" drew with nothing to focus, and focus stayed on the page)
    focusAt.current = reports.findIndex((r) => r.id === reportId);
    decide.mutate({ reportId, handled }, {
    // AC-9 (#1185), F426: either way everyone who reported it is told, with no count to get singular or plural
    onSuccess: () => {
      toast.success(handled ? "Marked handled. Everyone who reported it is told." : "Dismissed. Everyone who reported it is told no rule was broken.");
    },
    onError: (error) => {
      toastError(error, "update the report", { known: DECIDED_ELSEWHERE, retry: () => act(reportId, handled) });
      // decided elsewhere: the list is read again and it leaves, so focus still moves on; otherwise it's still there,
      // and focus stays on the button pressed
      if (error instanceof ApiError && error.code && READ_AGAIN.has(error.code)) void queryClient.invalidateQueries({ queryKey: ["reports"] });
      else focusAt.current = null;
    },
    });
  };
  return (
    <div ref={box} className="space-y-3">
      {missing}
      <ul aria-label="Reports" className="space-y-3">
        {reports.map((r) => {
          // MO-13 (#1333, G-6): one row per reported thing; a decision on it closes every report in it
          const group = r.group && r.group.reporters > 1 ? r.group : null;
          const notes = r.group?.notes.length ? r.group.notes : r.details ? [r.details] : [];
          return (
          <li key={r.id} id={`report-${r.id}`} data-report-ids={reportIdsOf(r).join(" ")} className="space-y-2 rounded-xl border p-4 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">{WHAT[r.targetType ?? ""] ?? r.targetType}</Badge>
              {group ? <span className="font-semibold">{groupLine(group)}</span>
                : <Badge variant="outline">{REASON[r.reason ?? ""] ?? r.reason}</Badge>}
              <span className="text-muted-foreground">
                {/* AD-5 (#1803): the report notice's own nouns (admin-phone.md:13): a person report is about their profile,
                    not by them; a picture is their profile picture */}
                {r.targetType === "USER" ? <><bdi translate="no">{personName(r.targetAuthor)}</bdi>'s profile</>
                  : r.targetType === "PROFILE_PICTURE" ? <><bdi translate="no">{personName(r.targetAuthor)}</bdi>'s profile picture</>
                  : <>by {record && r.targetAuthor?.login
                    ? <Link to={record(r.targetAuthor.login)} className="text-link underline underline-offset-4"><bdi translate="no">{personName(r.targetAuthor)}</bdi></Link>
                    : <bdi translate="no">{personName(r.targetAuthor)}</bdi>}</>}
                {group ? <> · reported first <span suppressHydrationWarning>{firstAt(group.firstReportedAt)}</span></>
                  : r.createdAt && <> · reported <RelativeTime value={r.createdAt} /></>}
              </span>
            </p>
            {r.pictureUrl && (                                                   // E42-S02: the picture as it was reported
              <img src={r.pictureUrl} alt={`Reported picture of ${personName(r.targetAuthor)}`}
                   className="size-24 rounded-full border object-cover" />
            )}
            {/* CM2-5 (#1079): from a space I can't read, nothing of it shows; Dismiss and Send to admins stay */}
            {r.readable === false ? <p className="text-muted-foreground">You can't read this space. An owner can act on it.</p>
              : r.deleted ? <p className="italic text-muted-foreground">Already deleted.</p>
              : r.excerpt && <blockquote dir="auto" className="border-l-2 pl-3 break-words">{r.excerpt}</blockquote>}
            {/* MO-13: every reporter's note, newest first, never who wrote it */}
            {notes.map((note, i) => <p key={i} className="text-muted-foreground">“<bdi translate="no">{note}</bdi>”</p>)}
            {r.sentToAdmins && <p className="text-xs text-muted-foreground">Sent to Clubroom admins.</p>}
            <div className="flex flex-wrap gap-2">
              {r.link && <Link to={r.link} className="text-link self-center underline underline-offset-4">Open</Link>}
              {!readOnly && <>
              <Button size="sm" variant="outline" aria-disabled={deciding || undefined} onClick={() => { if (!deciding) act(r.id ?? "", false); }}>Dismiss</Button>
              {/* MO-1 (#1215): a club's moderators can hand a report to the platform admins */}
              {r.clubId && !r.sentToAdmins && (
                <Button size="sm" variant="outline" aria-disabled={toAdmins.isPending || undefined}
                        onClick={() => { if (!toAdmins.isPending) toAdmins.mutate(r.id ?? "", {
                          onSuccess: () => toast.success("Sent to Clubroom admins. It stays here too."),
                          onError: (error) => {
                            toastError(error, "send it to the admins", { known: DECIDED_ELSEWHERE });
                            if (error instanceof ApiError && error.code && READ_AGAIN.has(error.code)) void queryClient.invalidateQueries({ queryKey: ["reports"] });
                          },
                        }); }}>Send to admins</Button>
              )}
              {r.readable === false ? null : r.targetType === "PROFILE_PICTURE"
                ? <Button size="sm" variant="destructive" onClick={() => setRemoving(r)}>Remove picture</Button>
                : <Button size="sm" aria-disabled={deciding || undefined} onClick={() => { if (!deciding) act(r.id ?? "", true); }}>Mark handled</Button>}
              {/* OM-4 (#1185): one step from the queue, no trip to the post */}
              {(r.targetType === "POST" || r.targetType === "COMMENT") && !r.deleted && r.clubId && (
                <Button size="sm" variant="destructive" onClick={() => setRemovingContent(r)}>Remove…</Button>
              )}
              </>}
            </div>
          </li>
          );
        })}
        <RemovePictureDialog report={removing} onClose={() => setRemoving(null)} />
        <RemoveContentDialog report={removingContent} onClose={() => setRemovingContent(null)} />
      </ul>
    </div>
  );
}

function RemoveContentDialog({ report, onClose }: { report: Report | null; onClose: () => void }) {
  const remove = useRemoveReported();
  const shown = useLastNonNull(report);
  const name = shown?.targetAuthor?.displayName;
  const what = shown?.targetType === "COMMENT" ? "comment" : "post";
  return (
    <RemoveWithReasonDialog action={`remove the ${what}`} open={report !== null} onClose={onClose} confirmLabel={`Remove ${what}`}
                            title={`Remove ${name ? `${isolate(name)}'s` : "this"} ${what}?`}
                            description="It disappears for members. They're told the reason and your note, never who removed it."
                            onConfirm={(removal) => remove.mutateAsync({ report: report!, removal })
                              .then(() => { toast.success(`${what === "post" ? "Post" : "Comment"} removed. The author is told.`); })} />
  );
}

/**
 * E42-S02: remove a reported picture, with a reason for the audit log (the person is told what happened, not the reason).
 * An upload is deleted; a 42 picture can't be used again until it changes on 42; initials show.
 */
function RemovePictureDialog({ report, onClose }: { report: Report | null; onClose: () => void }) {
  const remove = useRemoveReportedPicture();
  const shown = useLastNonNull(report);                        // keeps the name while the dialog fades out
  const name = shown?.targetAuthor?.displayName;
  return (
    <ConfirmDialog action="remove the picture" open={report !== null} onClose={onClose} title={`Remove ${name ? `${isolate(name)}'s` : "this"} picture?`}
                   description="Their profile shows initials instead. An uploaded picture is deleted; a 42 picture can't be used again until it changes on 42. They're told an admin removed it, but not your reason."
                   withReason confirmLabel="Remove picture" busyLabel="Removing…"
                   onConfirm={(reason) => remove.mutateAsync({ reportId: report?.id ?? "", reason: reason ?? "" })
                     .then(() => { toast.success("Picture removed. They've been told."); })} />
  );
}
