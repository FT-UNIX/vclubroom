import { InboxIcon } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "@/shared/navigation";
import { toast } from "sonner";
import { formatDate } from "@/shared/lib/dates";
import { UserPicker } from "@/features/membership";
import type { components } from "@/shared/api/schema";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { StatusBadge } from "@/shared/ui/StatusBadge";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { ErrorState } from "@/shared/ui/ErrorState";
import {
  type AdminClub, type ClubStatusFilter, useAdminClubs, useArchiveClub, useAssignOwner, useOwnerlessClubs,
} from "./api";

type UserSummary = components["schemas"]["UserSummary"];

const STATUSES: { value: ClubStatusFilter; label: string }[] = [
  { value: "ACTIVE", label: "Active" },
  { value: "PENDING_APPROVAL", label: "Pending" },
  { value: "ARCHIVED", label: "Archived" },
  { value: "REJECTED", label: "Rejected" },
];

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
  const { data, isPending, isError, refetch, isFetching } = ownerlessOnly ? orphans : all;
  const [archiving, setArchiving] = useState<AdminClub | null>(null);
  const [rescuing, setRescuing] = useState<AdminClub | null>(null);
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
      {isPending && <Skeleton className="h-24" />}
      {/* CL-1 (#1064): a failed list is never a blank page or "No clubs" */}
      {isError && !data && <ErrorState what="the clubs" onRetry={refetch} retrying={isFetching} />}
      {data?.items?.length === 0 && (ownerlessOnly
        ? <EmptyState icon={InboxIcon} title="Every club has an owner." />                  // CL-5
        : <EmptyState icon={InboxIcon} title="No clubs with this status" />)}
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
                {club.status === "ACTIVE" && club.ownerless && (
                  <Button size="sm" onClick={() => setRescuing(club)}>Find an owner</Button>
                )}
                {club.status === "ACTIVE" && (
                  <Button variant="outline" size="sm" onClick={() => setArchiving(club)}>Archive</Button>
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
      <OwnerDialog club={rescuing} onClose={() => setRescuing(null)} />
    </>
  );
}

function ArchiveDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const archive = useArchiveClub();
  const shown = useLastNonNull(club);                          // keeps the name while the dialog fades out
  return (
    <ConfirmDialog open={club !== null} onClose={onClose} title={`Archive ${shown?.name}?`}
                   description="Its current era ends. Everything stays readable, but nothing new can be posted, and nobody can join. Pending join requests and ownership invitations are closed."
                   reason={{ label: "Reason", hint: "Shown on the club page.", required: true }}
                   confirmLabel="Archive club" busyLabel="Archiving…"
                   onConfirm={(reason) => {
                     const name = club?.name ?? "The club";             // F1064-3: named before the request, never "undefined"
                     return archive.mutateAsync({ clubId: club?.id ?? "", reason: reason ?? "" })
                       .then(() => { toast.success(`${name} was archived.`); });
                   }} />
  );
}

/** The owner rescue (E34-S06, U-10): a club nobody owns gets a new owner, usually one of its members. */
function OwnerDialog({ club, onClose }: { club: AdminClub | null; onClose: () => void }) {
  const assign = useAssignOwner();
  const [person, setPerson] = useState<UserSummary | null>(null);

  function close() {
    setPerson(null);
    onClose();
  }

  function onConfirm() {
    assign.mutate({ clubId: club!.id!, userId: person!.id! }, {
      onSuccess: () => {
        toast.success(`${person!.displayName ?? person!.login} now owns ${club!.name}.`);
        close();
      },
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <Dialog open={club !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Find an owner for {club?.name}</DialogTitle>
          <DialogDescription>
            Nobody owns this club, so nobody can manage it. Pick one of its members (a moderator is a good choice). They
            become an owner straight away, and the change goes in the audit log.
          </DialogDescription>
        </DialogHeader>
        {club?.id && <UserPicker label="Search the club's members" clubId={club.id} includeOwners value={person} onChange={setPerson} />}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button disabled={!person || assign.isPending} onClick={onConfirm}>Make owner</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
