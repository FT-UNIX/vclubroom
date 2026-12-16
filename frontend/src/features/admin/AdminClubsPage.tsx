import { InboxIcon } from "lucide-react";
import { toastError } from "@/shared/ui/toastError";
import { useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDate } from "@/shared/lib/dates";
import { untilText } from "./untilText";
import { UserPicker } from "@/features/membership";
import type { components } from "@/shared/api/schema";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { AUDIT_REASON, ConfirmDialog, REASON_MISSING, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Textarea } from "@/shared/ui/textarea";

/** PT-31, #496: an audit reason takes up to 500 characters. */
const AUDIT_REASON_LIMIT = 500;
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { StatusBadge } from "@/shared/ui/StatusBadge";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Loading } from "@/shared/ui/Loading";
import { failedLoad } from "@/shared/ui/failedLoad";
import {
  type AdminClub, type ClubStatusFilter, archiveConsequences, restoreUntil, useAdminClubs, useArchiveClub, useArchivePreview, useAssignOwner, useOwnerlessClubs, useRestoreClub,
} from "./api";
import { isolate } from "@/shared/lib/bidi";

type UserSummary = components["schemas"]["UserSummary"];

const STATUSES: { value: ClubStatusFilter; label: string }[] = [
  { value: "ACTIVE", label: "Active" },
  { value: "PENDING_APPROVAL", label: "Pending" },
  { value: "ARCHIVED", label: "Archived" },
  { value: "REJECTED", label: "Rejected" },
];

/** AD-7 (#1430): each tab's own empty words (Rejected keeps the general line). */
const EMPTY: Partial<Record<ClubStatusFilter, string>> = {
  ACTIVE: "No active clubs yet.",
  PENDING_APPROVAL: "No clubs waiting for approval.",
  ARCHIVED: "No archived clubs.",
};

/**
 * /admin/clubs (E15-S01): every club by status; active clubs can be archived (E14-S01, D-13). "No owner" lists the
 * clubs left without an owner, each with the owner rescue (E34-S06).
 */
export function AdminClubsPage() {
  const [params, setParams] = useSearchParams();
  const ownerlessOnly = params.has("ownerless");
  const [status, setStatus] = useState<ClubStatusFilter>("ACTIVE");
  const all = useAdminClubs(status);
  const orphans = useOwnerlessClubs();
  const shown = ownerlessOnly ? orphans : all;
  const { data, isPending } = shown;
  const [archiving, setArchiving] = useState<AdminClub | null>(null);
  const [rescuing, setRescuing] = useState<AdminClub | null>(null);
  const [restoring, setRestoring] = useState<AdminClub | null>(null);
  const orphanCount = orphans.data?.items?.length ?? 0;

  return (
    <>
      <PageHeader title="All clubs" />
      <Tabs value={ownerlessOnly ? "OWNERLESS" : status} className="mb-4"
            onValueChange={(value) => {
              if (value === "OWNERLESS") setParams({ ownerless: "1" }, { replace: true });
              else { setParams({}, { replace: true }); setStatus(value as ClubStatusFilter); }
            }}>
        <TabsList className="max-w-full overflow-x-auto">
          {STATUSES.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
          <TabsTrigger value="OWNERLESS">No owner{orphanCount > 0 && ` (${orphanCount})`}</TabsTrigger>
        </TabsList>
      </Tabs>
      {isPending && <Loading label="Loading clubs…"><Skeleton className="h-24" /></Loading>}
      {failedLoad(shown, "the clubs")}
      {data?.items?.length === 0 && <EmptyState icon={InboxIcon} title={ownerlessOnly ? "Every club has an owner." : EMPTY[status] ?? "No clubs with this status"} />}
      <div className="space-y-2">
        {data?.items?.map((club) => (
          <Card key={club.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <Link to={`/c/${club.slug}`} className="font-medium hover:underline">{club.name}</Link>
                {club.createdAt && <p className="text-xs text-muted-foreground">Created {formatDate(club.createdAt)}</p>}
                {/* CL-4 (#1064): a turned-down club shows why */}
                {club.status === "REJECTED" && club.reviewNote && <p className="text-sm text-muted-foreground">Turned down: {club.reviewNote}</p>}
              </div>
              <div className="flex items-center gap-2">
                {club.ownerless && <Badge variant="destructive">No owner</Badge>}
                <StatusBadge status={club.status as ClubStatusFilter} />
                {club.status === "ARCHIVED" && club.archivedBy === "OWNERS" && <span className="text-xs text-muted-foreground">Archived by its owners</span>}
                {club.status === "ACTIVE" && club.ownerless && (
                  <Button size="sm" onClick={() => setRescuing(club)}>Find an owner</Button>
                )}
                {club.status === "ACTIVE" && (
                  <Button variant="outline" size="sm" onClick={() => setArchiving(club)}>Archive…</Button>
                )}
                {restoreUntil(club) && (
                  // WQ-14: the deadline as text under the button, not a tooltip touch and screen readers miss
                  <span className="inline-flex flex-col items-start gap-0.5">
                    <Button variant="outline" size="sm" aria-describedby={`restore-until-${club.id}`}
                            onClick={() => setRestoring(club)}>Restore…</Button>
                    <span id={`restore-until-${club.id}`} className="text-xs text-muted-foreground">{untilText(restoreUntil(club)!)}</span>
                  </span>
                )}
                {/* CL-4 (#1064): a pending club is decided on To approve, one tap away, not a dead end here */}
                {club.status === "PENDING_APPROVAL" && (
                  <Link to="/admin/approvals" className={buttonVariants({ variant: "outline", size: "sm" })}>Review</Link>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <ArchiveDialog club={archiving} onClose={() => setArchiving(null)} />
      <RestoreDialog club={restoring} onClose={() => setRestoring(null)} />
      <OwnerDialog club={rescuing} onClose={() => setRescuing(null)} />
    </>
  );
}

/** "Until Sat 9 Jan" ("Until today" on the last day). */

/** CM2-7 (#1206): an archive done by mistake, undone within 30 days. */
function RestoreDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const restore = useRestoreClub();
  const shown = useLastNonNull(club);
  return (
    <ConfirmDialog action="restore the club" open={club !== null} onClose={onClose} title={`Restore ${isolate(shown?.name)}?`}
                   description="It opens again as it was, with the same owners and the same era. Events cancelled by the archive stay cancelled."
                   confirmLabel="Restore club" busyLabel="Restoring…" withReason
                   onConfirm={(reason) => restore.mutateAsync({ clubId: club?.id ?? "", reason: reason ?? "" }).then(() => { toast.success(`${isolate(shown?.name)} is open again.`); })} />
  );
}

function ArchiveDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const archive = useArchiveClub();
  const { data: preview } = useArchivePreview(club?.id);
  const shown = useLastNonNull(club);                          // keeps the name while the dialog fades out
  return (
    <ConfirmDialog action="archive the club" open={club !== null} onClose={onClose} title={`Archive ${isolate(shown?.name)}?`}
                   // CM2-7 (#1206): who hears about it, with the server's counts once they're in
                   description={`Its current era ends. Everything stays readable, but nothing new can be posted, and nobody can join. ${archiveConsequences(preview)}`}
                   reason={{ label: "Reason", hint: "Shown on the club page.", required: true }}
                   confirmLabel="Archive club" busyLabel="Archiving…"
                   onConfirm={(reason) => {
                     const name = club?.name ?? "The club";             // F1064-3: named before the request, never "undefined"
                     return archive.mutateAsync({ clubId: club?.id ?? "", reason: reason ?? "" })
                       .then(() => { toast.success(`${isolate(name)} was archived.`); });
                   }} />
  );
}

/** The owner rescue (E34-S06, U-10): a club nobody owns gets a new owner, usually one of its members. */
function OwnerDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const assign = useAssignOwner();
  const [person, setPerson] = useState<UserSummary | null>(null);
  const [reason, setReason] = useState("");                         // #496: every power action says why
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [nobody, setNobody] = useState(false);

  function close() {
    setPerson(null);
    setNobody(false);
    setReason("");
    setReasonError(null);
    onClose();
  }

  function onConfirm() {
    if (!person) {                                                     // OW-2 (PT-30): say why, at the picker
      setNobody(true);
      document.getElementById("new-owner")?.focus();
      return;
    }
    const problem = !reason.trim() ? REASON_MISSING : overLimitError(textLength(reason.trim()), AUDIT_REASON_LIMIT);
    if (problem) {
      setReasonError(problem);
      document.getElementById("owner-reason")?.focus();
      return;
    }
    assign.mutate({ clubId: club!.id!, userId: person!.id!, reason: reason.trim() }, {
      onSuccess: () => {
        toast.success(`${isolate(person!.displayName ?? person!.login)} now owns ${isolate(club!.name)}.`);
        close();
      },
      onError: (error) => toastError(error, "give them the club"),
    });
  }

  return (
    <Dialog open={club !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Find an owner for <bdi translate="no">{club?.name}</bdi></DialogTitle>
          <DialogDescription>
            Nobody owns this club, so nobody can manage it. Pick one of its members (a moderator is a good choice). They
            become an owner straight away, and the change goes in the audit log.
          </DialogDescription>
        </DialogHeader>
        {club?.id && <UserPicker id="new-owner" label="Search the club's members" clubId={club.id} includeOwners value={person}
                                     onChange={(user) => { setPerson(user); setNobody(false); }} error={nobody && !person ? "Choose someone first." : null} />}
        {person && (
          <p className="text-sm">They get every power in the club. {isolate((person.displayName ?? person.login ?? "They").split(" ")[0])} and <bdi translate="no">{club?.name}</bdi>'s owners are told.</p>
        )}
        <Field>
          <FieldLabel htmlFor="owner-reason">{AUDIT_REASON.label} (required)</FieldLabel>
          <Textarea id="owner-reason" rows={2} placeholder={AUDIT_REASON.placeholder} value={reason} aria-required aria-invalid={!!reasonError || undefined}
                    aria-describedby={reasonError ? "owner-reason-error owner-reason-hint" : "owner-reason-hint"}
                    onChange={(e) => { setReason(e.target.value); setReasonError(null); }} />
          {reasonError && <p id="owner-reason-error" className="text-xs font-medium text-destructive-ink">{reasonError}</p>}
          <p id="owner-reason-hint" className="text-xs text-muted-foreground">{AUDIT_REASON.hint}</p>
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button busy={assign.isPending} onClick={onConfirm}>Make owner</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
