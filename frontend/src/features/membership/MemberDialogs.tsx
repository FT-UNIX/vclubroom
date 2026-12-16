// The members page's dialogs, loaded when one is first opened (the size budget, #1556)
import { useId, useState, useEffect } from "react";
import { toast } from "sonner";
import { ApiError, failureLine } from "@/shared/api/errors";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { type ClubPermission, type ClubRole, type Member, useAssignRoles, useBlockMember, useRemoveMember, useRoles } from "./api";
import { membershipKeys } from "./keys";
import { RemoveWithReasonDialog } from "@/features/reports";
import { Checkbox } from "@/shared/ui/checkbox";
import { isolate } from "@/shared/lib/bidi";

export function BlockMemberDialog({ clubId, clubName, member, onClose, onRemoved }: {
  /** lazyDialog's: whether it's open (shown follows the member) */
  open: boolean;
  clubId: string;
  clubName?: string;
  member: Member | null;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const block = useBlockMember(clubId);
  const queryClient = useQueryClient();
  const shown = useLastNonNull(member);
  const club = clubName ?? "the club";
  return (
    <RemoveWithReasonDialog action={`remove and block ${isolate(shown?.displayName ?? "them")}`} open={member !== null} onClose={onClose} title={`Remove and block ${isolate(shown?.displayName)}?`}
                   description={`They leave ${isolate(club)} and can't join or ask to join again until someone unblocks them in Club settings › Blocked. What they posted stays.`}
                   confirmLabel="Remove and block"
                   onConfirm={(removal) => block.mutateAsync({ userId: member?.userId ?? "", removal })
                     .then(() => { toast.success(`${isolate(shown?.displayName)} was removed and blocked.`); onRemoved?.(); }, refreshIfAbove(queryClient, clubId))} />
  );
}

/** CM2-10 (#1519, #1548): why someone is removed. The first is a plain removal; the other two are moderation. */
const REMOVAL_REASONS = [
  { value: "left", label: "They asked to leave or stopped coming", moderation: false },
  { value: "rules", label: "Broke the club's rules", moderation: true },
  { value: "spam", label: "Spam or a fake account", moderation: true },
] as const;

/**
 * CM2-10: Remove asks why, with no default (PT-30: Remove stays enabled, and without a choice says "Choose why.").
 * The choice says what it means right under it, and that they'll see it; a moderation removal turns off their invite
 * links and makes them ask to join again.
 */
export function RemoveMemberDialog({ clubId, clubName, member, onClose, onRemoved }: {
  /** lazyDialog's: whether it's open (shown follows the member) */
  open: boolean;
  clubId: string;
  clubName?: string;
  member: Member | null;
  onClose: () => void;
  onRemoved?: () => void;
}) {
  const remove = useRemoveMember(clubId);
  const queryClient = useQueryClient();
  const shown = useLastNonNull(member);                        // keeps the name while the dialog fades out
  const [why, setWhy] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const whyId = useId();
  const chosen = REMOVAL_REASONS.find((r) => r.value === why);
  const first = (shown?.displayName ?? shown?.login ?? "They").split(" ")[0];
  const close = () => { setWhy(null); setMissing(false); onClose(); };
  return (
    <ConfirmDialog action={`remove ${isolate(shown?.displayName ?? "them")}`} open={member !== null} onClose={close} tone="danger"
                   title={`Remove ${isolate(shown?.displayName)} from ${clubName ?? "the club"}?`} description="What they posted stays."
                   confirmLabel="Remove" busyLabel="Removing…"
                   validate={() => {
                     if (chosen) return true;
                     setMissing(true);
                     document.getElementById(whyId)?.querySelector<HTMLElement>("[role=radio]")?.focus();
                     return false;
                   }}
                   onConfirm={() => remove.mutateAsync({
                     userId: member?.userId ?? "",
                     removal: { moderation: chosen?.moderation ?? true, reason: chosen?.label },
                   }).then(() => { toast.success(`${isolate(shown?.displayName)} was removed.`); setWhy(null); onRemoved?.(); }, refreshIfAbove(queryClient, clubId))}>
      <RadioFieldset legend="Why?" value={why} id={whyId} onValueChange={(next) => { setWhy(next as string); setMissing(false); }}
                     aria-invalid={missing || undefined} aria-describedby={missing ? `${whyId}-missing` : chosen ? `${whyId}-means` : undefined}>
        {REMOVAL_REASONS.map((r) => <RadioOption key={r.value} value={r.value} label={r.label} />)}
      </RadioFieldset>
      {missing && <p id={`${whyId}-missing`} role="alert" className="text-sm text-destructive-ink">Choose why.</p>}
      {chosen && (
        <p id={`${whyId}-means`} className="text-sm">
          {chosen.moderation
            ? "Their invite links stop working, and they'll need to ask to join again (approvers see why)."
            : "They can join again like anyone."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{first} will see the reason you choose.</p>
    </ConfirmDialog>
  );
}

/**
 * Which custom roles a member holds. A role that can do more than you can is greyed out, unless they already hold it:
 * taking a role away is always allowed (BR-14).
 */
export function AssignRolesDialog({ clubId, member, held, onClose }: {
  /** lazyDialog's: whether it's open (shown follows the member) */
  open: boolean;
  clubId: string;
  member: Member;
  held: Set<ClubPermission>;
  onClose: () => void;
}) {
  // load-state: picker options in the roles dialog
  const { data: roles = [] } = useRoles(clubId);
  const assign = useAssignRoles(clubId);
  const holds = new Set((member.roles ?? []).filter((role) => !role.system).map((role) => role.id));
  const [chosen, setChosen] = useState<Set<string | undefined>>(holds);
  const custom = roles.filter((role) => !role.system);
  const within = (role: ClubRole) => (role.permissions ?? []).every((p) => held.has(p));

  function toggle(roleId: string | undefined, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(roleId);
    else next.delete(roleId);
    setChosen(next);
  }

  // CS-U3: a refusal (MEMBER_WOULD_EQUAL_YOU: "That would give Rui every power you have…") stays in the dialog, under
  // the list, and takes focus; it never hides behind the modal as a toast
  const [failed, setFailed] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const failedId = useId();
  // the line takes focus once it's on screen, after the dialog's own focus handling
  useEffect(() => { if (failed) document.getElementById(failedId)?.focus(); }, [failed, failedId]);

  function onSave() {
    setFailed(null);
    assign.mutate({ userId: member.userId!, roleIds: [...chosen].filter((id): id is string => !!id) }, {
      onSuccess: () => {
        toast.success(`Roles of ${isolate(member.displayName)} saved.`);
        onClose();
      },
      onError: (error) => {
        setFailed(failureLine(error, "save the roles") || "Couldn't save the roles. Try again.");
        // a stale page: the rows (MEMBER_ABOVE_YOU) or the roles on offer (ROLE_NOT_ASSIGNABLE) are read again
        if (error instanceof ApiError && error.code === "MEMBER_ABOVE_YOU") void queryClient.invalidateQueries({ queryKey: ["club", clubId] });
        if (error instanceof ApiError && error.code === "ROLE_NOT_ASSIGNABLE") void queryClient.invalidateQueries({ queryKey: membershipKeys.roles(clubId) });
      },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roles of <bdi translate="no">{member.displayName}</bdi></DialogTitle>
          <DialogDescription>Everyone is a Member; owners are made in Settings › Ownership.</DialogDescription>
        </DialogHeader>
        {custom.length === 0
          ? <p className="text-sm text-muted-foreground">The club has no custom roles yet: create them in Settings › Roles.</p>
          : (
            <fieldset className="space-y-2">
              <legend className="sr-only">Custom roles</legend>
              {custom.map((role) => {
                const allowed = within(role) || holds.has(role.id);
                return (
                  <label key={role.id} className={`flex items-center gap-3 rounded-lg border p-2 text-sm ${allowed ? "" : "text-muted-foreground"}`}>
                    <Checkbox checked={chosen.has(role.id)} disabled={!allowed}
 onCheckedChange={(checked) => toggle(role.id, checked)} />
                    <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: role.color ?? "#64748b" }} />
                    {role.name}
                    {!allowed && <span className="text-muted-foreground">(can do more than you)</span>}
                  </label>
                );
              })}
            </fieldset>
          )}
        {failed && <p id={failedId} tabIndex={-1} role="alert" className="text-sm text-destructive-ink">{failed}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={custom.length === 0} busy={assign.isPending} onClick={onSave}>Save roles</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * MB-1 (#1079): a page from before their roles changed (or mine) offered Remove. The dialog says the server's words
 * (MEMBER_ABOVE_YOU: "You can only act on members whose permissions you also have.") and the rows are read again, so
 * the button goes. Any failure still reaches the dialog.
 */
function refreshIfAbove(queryClient: QueryClient, clubId: string) {
  return (error: unknown): never => {
    if (error instanceof ApiError && error.code === "MEMBER_ABOVE_YOU") void queryClient.invalidateQueries({ queryKey: ["club", clubId] });
    throw error;
  };
}
