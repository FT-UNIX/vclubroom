import { CrownIcon, LockIcon, PlusIcon } from "lucide-react";
import { useState, useId, useEffect } from "react";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field, FieldLabel } from "@/shared/ui/field";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Input } from "@/shared/ui/input";
import {
  type ClubPermission, type ClubRole, type PermissionInfo, useDeleteRole, useMyMembership, usePermissions, useRoles, useSaveRole,
} from "./api";
import { can } from "./can";
import { Checkbox } from "@/shared/ui/checkbox";
import { failureLine } from "@/shared/api/errors";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";

const COLORS = ["#10b981", "#3b82f6", "#8b5cf6", "#ec4899", "#f97316", "#64748b"];

/**
 * Club settings › Roles (E13-S02, ROLE_MANAGE): the club's roles and what each may do. Owner can do everything and
 * never changes; Member keeps its name, but its permissions are every member's; custom roles are yours to shape.
 * Permissions you do not hold are greyed out: nobody hands out more than they have (BR-14).
 */
export function RolesEditor() {
  const club = useOutletContext<{ id?: string }>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const allowed = can(membership, "ROLE_MANAGE");
  const rolesQuery = useRoles(clubId, allowed);
  const roles = rolesQuery.data;
  const catalogueQuery = usePermissions();
  const catalogue = catalogueQuery.data ?? [];
  const [editing, setEditing] = useState<ClubRole | "new" | null>(null);
  const [deleting, setDeleting] = useState<ClubRole | null>(null);

  // PT-18, #1137: a failed load says so, with Try again, before any spinner or empty state
  const failed = failedLoad([membershipQuery, rolesQuery, catalogueQuery], "roles");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    return <EmptyState icon={LockIcon} title="Only role managers see this" description="Ask an owner for a role with the Manage roles permission." />;
  }
  if (!roles) return <FullPageSpinner />;
  const labels = new Map(catalogue.map((p) => [p.code, p.label]));
  const held = new Set(membership.permissions ?? []);
  // CS-U2 (U-299 A): a role with every power I have is at my level, so only an owner changes it (ROLE_NOT_BELOW_YOU)
  const atMyLevel = (role: ClubRole) => !membership.owner && !role.owner && [...held].every((p) => (role.permissions ?? []).includes(p));

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" /> New role</Button>
      </div>
      <ul aria-label="Roles" className="space-y-3">
        {roles.map((role) => (
          <li key={role.id}>
            <Card size="sm">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: role.color ?? "#64748b" }} />
                  {role.owner && <CrownIcon className="size-4 text-amber-500" aria-hidden="true" />}
                  {role.name}
                  <span className="text-sm font-normal text-muted-foreground">
                    {role.memberCount} {role.memberCount === 1 ? "member" : "members"}
                  </span>
                </CardTitle>
                {atMyLevel(role) ? (
                  <p className="text-sm text-muted-foreground"><bdi>{role.name}</bdi> has every power you have, so only an owner can change it.</p>
                ) : !role.owner && (
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setEditing(role)}>
                      {role.system ? "Edit permissions" : "Edit"}
                    </Button>
                    {!role.system && <Button variant="outline" size="sm" onClick={() => setDeleting(role)}>Delete…</Button>}
                  </div>
                )}
              </CardHeader>
              <CardContent className="flex flex-wrap gap-1">
                {role.owner
                  ? <p className="text-sm text-muted-foreground">Every permission, always.</p>
                  : role.permissions?.length
                    ? role.permissions.map((p) => <Badge key={p} variant="secondary">{labels.get(p) ?? p}</Badge>)
                    : <p className="text-sm text-muted-foreground">No extra permissions: reading and writing where the spaces allow.</p>}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {editing !== null && (
        <RoleDialog clubId={clubId} role={editing === "new" ? null : editing} catalogue={catalogue} held={held}
                    onClose={() => setEditing(null)} />
      )}
      <DeleteRoleDialog clubId={clubId} role={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function RoleDialog({ clubId, role, catalogue, held, onClose }: {
  clubId: string;
  role: ClubRole | null;
  catalogue: PermissionInfo[];
  held: Set<ClubPermission>;
  onClose: () => void;
}) {
  const save = useSaveRole(clubId);
  const [name, setName] = useState(role?.name ?? "");
  const [noName, setNoName] = useState(false);
  const [color, setColor] = useState(role?.color ?? COLORS[0]!);
  const [permissions, setPermissions] = useState<Set<ClubPermission>>(new Set(role?.permissions ?? []));
  const system = role?.system ?? false;

  function toggle(code: ClubPermission, on: boolean) {
    const next = new Set(permissions);
    if (on) next.add(code);
    else next.delete(code);
    setPermissions(next);
  }

  // CS-U2, CS-U3: a refusal ("Event lead would have every power you have, so only an owner can do that.", or a holder
  // who would equal me) is said under the list on Save (PT-30), with focus, never as a toast behind the dialog
  const [failed, setFailed] = useState<string | null>(null);
  const failedId = useId();
  // the line takes focus once it's on screen, after the dialog's own focus handling
  useEffect(() => { if (failed) document.getElementById(failedId)?.focus(); }, [failed, failedId]);

  function onSave() {
    setFailed(null);
    if (save.isPending) return;
    if (!system && !name.trim()) {                                 // SR-2 (PT-30): say what's missing, at the field
      setNoName(true);
      document.getElementById("role-name")?.focus();
      return;
    }
    const body = system ? { permissions: [...permissions] } : { name: name.trim(), color, permissions: [...permissions] };
    save.mutate({ roleId: role?.id, body }, {
      onSuccess: (saved) => {
        toast.success(role ? `${isolate(saved.name)} saved.` : `${isolate(saved.name)} created.`);
        onClose();
      },
      onError: (error) => {
        setFailed(failureLine(error, "save the role") || "Couldn't save the role. Try again.");
      },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{role ? `Edit ${role.name}` : "New role"}</DialogTitle>
          <DialogDescription>
            {system ? "Every member holds this role: what you allow here, every member may do." : "Give it a name, a colour and what it may do."}
          </DialogDescription>
        </DialogHeader>
        {!system && (
          <>
            <Field>
              <FieldLabel htmlFor="role-name">Name</FieldLabel>
              <Input id="role-name" maxLength={40} value={name} onChange={(event) => { setName(event.target.value); setNoName(false); }} placeholder="Event lead"
                     aria-invalid={noName || undefined} aria-describedby={noName ? "role-name-error" : undefined} />
              {noName && <p id="role-name-error" className="text-xs font-medium text-destructive-ink">Give the role a name.</p>}
            </Field>
            <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2 pointer-coarse:gap-3">
              {COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)}
                        className="size-7 rounded-full outline-hidden pointer-coarse:size-11 ring-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring aria-checked:ring-2 aria-checked:ring-foreground"
                        style={{ backgroundColor: c }} />
              ))}
            </div>
          </>
        )}
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Permissions</legend>
          {catalogue.map((p) => {
            const mine = held.has(p.code!);
            return (
              <label key={p.code} className={`flex items-start gap-3 rounded-lg border p-2 text-sm ${mine ? "" : "opacity-60"}`}>
                <Checkbox className="mt-1" checked={permissions.has(p.code!)} disabled={!mine}
 onCheckedChange={(checked) => toggle(p.code!, checked)} />
                <span>
                  <span className="block font-medium">{p.label}</span>
                  <span className="block text-muted-foreground">{p.description}{!mine && " You don't have this permission yourself."}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {failed && <p id={failedId} tabIndex={-1} role="alert" className="text-sm text-destructive-ink">{failed}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button busy={save.isPending} onClick={onSave}>{role ? "Save" : "Create role"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteRoleDialog({ clubId, role, onClose }: { clubId: string; role: ClubRole | null; onClose: () => void }) {
  const remove = useDeleteRole(clubId);
  const shown = useLastNonNull(role);                          // keeps the name while the dialog fades out
  return (
    <ConfirmDialog action="delete the role" open={role !== null} onClose={onClose} title={`Delete ${isolate(shown?.name)}?`}
                   description={shown?.memberCount ? `${shown.memberCount} ${shown.memberCount === 1 ? "member loses" : "members lose"} it, and what it allowed.` : "Nobody holds it."}
                   confirmLabel="Delete role" busyLabel="Deleting…"
                   onConfirm={() => remove.mutateAsync(role?.id ?? "").then(() => { toast.success(`${isolate(shown?.name)} deleted.`); })} />
  );
}
