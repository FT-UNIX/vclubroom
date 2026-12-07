import { FlagIcon } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { formatRelative } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Skeleton } from "@/shared/ui/skeleton";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";
import { type Report, useDecideReport, useRemoveReportedPicture } from "./api";

const REASON: Record<string, string> = { SPAM: "Spam", HARASSMENT: "Harassment", INAPPROPRIATE: "Inappropriate", OTHER: "Other" };
const WHAT: Record<string, string> = { POST: "Post", COMMENT: "Comment", MESSAGE: "Chat message", USER: "Person", DIRECT_MESSAGE: "Direct message",
  COMMUNITY_POST: "Community post", ROOM_MESSAGE: "Community chat message", EMOJI: "Custom emoji", PROFILE_PICTURE: "Profile picture" };

/** Open reports, newest first: what, by whom it was written, why, and Dismiss / Handled (E25-S02). */
export function ReportQueue({ reports, isPending }: { reports: Report[] | undefined; isPending: boolean }) {
  const decide = useDecideReport();
  const [removing, setRemoving] = useState<Report | null>(null);
  if (isPending) return <Skeleton className="h-32" />;
  if (!reports?.length) return <EmptyState icon={FlagIcon} title="No open reports" description="When someone reports something, it shows up here." />;
  const act = (reportId: string, handled: boolean) => decide.mutate({ reportId, handled }, {
    onSuccess: () => toast.success(handled ? "Marked handled. The reporter is told it was dealt with." : "Dismissed. The reporter is told it was dealt with."),
    onError: (error) => toast.error(error.message),
  });
  return (
    <ul aria-label="Reports" className="space-y-3">
      {reports.map((r) => (
        <li key={r.id} className="space-y-2 rounded-xl border p-4 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{WHAT[r.targetType ?? ""] ?? r.targetType}</Badge>
            <Badge variant="outline">{REASON[r.reason ?? ""] ?? r.reason}</Badge>
            <span className="text-muted-foreground">
              by {r.targetAuthor?.displayName ?? "someone"}{r.createdAt ? ` · reported ${formatRelative(r.createdAt)}` : ""}
            </span>
          </p>
          {r.pictureUrl && (                                                   // E42-S02: the picture as it was reported
            <img src={r.pictureUrl} alt={`Reported picture of ${r.targetAuthor?.displayName ?? "someone"}`}
                 className="size-24 rounded-full border object-cover" />
          )}
          {r.deleted ? <p className="italic text-muted-foreground">Already deleted.</p>
            : r.excerpt && <blockquote className="border-l-2 pl-3 break-words">{r.excerpt}</blockquote>}
          {r.details && <p className="text-muted-foreground">“{r.details}”</p>}
          <div className="flex flex-wrap gap-2">
            {r.link && <Link to={r.link} className="self-center underline underline-offset-4">Open</Link>}
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => act(r.id ?? "", false)}>Dismiss</Button>
            {r.targetType === "PROFILE_PICTURE"
              ? <Button size="sm" variant="destructive" onClick={() => setRemoving(r)}>Remove picture</Button>
              : <Button size="sm" disabled={decide.isPending} onClick={() => act(r.id ?? "", true)}>Handled</Button>}
          </div>
        </li>
      ))}
      <RemovePictureDialog report={removing} onClose={() => setRemoving(null)} />
    </ul>
  );
}

/**
 * E42-S02: remove a reported picture, with a reason for the audit log (the person is told what happened, not the reason).
 * An upload is deleted; a 42 picture can't be used again until it changes on 42; initials show.
 */
function RemovePictureDialog({ report, onClose }: { report: Report | null; onClose: () => void }) {
  const remove = useRemoveReportedPicture();
  const [reason, setReason] = useState("");
  const name = report?.targetAuthor?.displayName ?? "their";
  function close() {
    setReason("");
    onClose();
  }
  return (
    <Dialog open={report !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {report?.targetAuthor?.displayName ? `${name}'s` : "this"} picture?</DialogTitle>
          <DialogDescription>
            Their profile shows initials instead. An uploaded picture is deleted; a 42 picture can't be used again until it
            changes on 42. They're told an admin removed it, but not your reason.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="remove-picture-reason">Reason (for the audit log)</FieldLabel>
          <Textarea id="remove-picture-reason" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="destructive" disabled={!reason.trim() || remove.isPending}
                  onClick={() => remove.mutate({ reportId: report?.id ?? "", reason: reason.trim() }, {
                    onSuccess: () => { toast.success("Picture removed. They've been told."); close(); },
                    onError: (e) => toast.error(e.message),
                  })}>
            Remove picture
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
