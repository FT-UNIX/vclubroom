import { CrownIcon, LockIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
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
  type ClubPermission, type ClubRole, type PermissionInfo, useDeleteRole, useMembers, useMyMembership, usePermissions, useRoles, useSaveRole,
} from "./api";
import { can } from "./can";
import { Checkbox } from "@/shared/ui/checkbox";
import { failedLoad } from "@/shared/ui/failedLoad";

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
  // R2C-3: a role that can do more than me can't be changed or deleted by me (the server refuses even a rename)
  const aboveMe = (role: ClubRole) => (role.permissions ?? []).some((p) => !held.has(p));
  /** R2C-17: what I could still do if this role allowed `next` instead (my other roles unchanged). */
  const mineWith = (role: ClubRole | null, next: Set<ClubPermission> | null) => {
    if (membership.owner) return null;                       // owners keep every permission whatever the roles say
    // Only changing or deleting a role I hold can take a permission from me; a new role or someone else's can't
    if (!role || !(membership.roles ?? []).some((held) => held.id === role.id)) return null;
    const after = new Set<ClubPermission>();
    for (const r of roles) {
      if (!(membership.roles ?? []).some((h) => h.id === r.id)) continue;
      const perms = role && r.id === role.id ? (next ?? new Set<ClubPermission>()) : new Set(r.permissions ?? []);
      perms.forEach((x) => after.add(x));
    }
    return after;
  };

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
                {!role.owner && aboveMe(role) && (
                  <p className="text-sm text-muted-foreground">This role can do more than you.</p>
                )}
                {!role.owner && !aboveMe(role) && (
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
                    locksMeOut={(next) => { const after = mineWith(editing === "new" ? null : editing, next); return !!after && !after.has("ROLE_MANAGE"); }}
                    everyone={roles.find((r) => r.system && !r.owner)?.memberCount ?? 0}
                    onClose={() => setEditing(null)} />
      )}
      <DeleteRoleDialog clubId={clubId} role={deleting} onClose={() => setDeleting(null)}
                        locksMeOut={!!deleting && (() => { const after = mineWith(deleting, null); return !!after && !after.has("ROLE_MANAGE"); })()} />
    </div>
  );
}

function RoleDialog({ clubId, role, catalogue, held, locksMeOut, everyone, onClose }: {
  clubId: string;
  role: ClubRole | null;
  catalogue: PermissionInfo[];
  held: Set<ClubPermission>;
  /** R2C-17: whether saving these permissions takes Manage roles away from me. */
  locksMeOut: (next: Set<ClubPermission>) => boolean;
  /** How many members the Member role covers (R2C-18). */
  everyone: number;
  onClose: () => void;
}) {
  const [warning, setWarning] = useState<string | null>(null);
  const save = useSaveRole(clubId);
  const [name, setName] = useState(role?.name ?? "");
  const [color, setColor] = useState(role?.color ?? COLORS[0]!);
  const [permissions, setPermissions] = useState<Set<ClubPermission>>(new Set(role?.permissions ?? []));
  const system = role?.system ?? false;

  function toggle(code: ClubPermission, on: boolean) {
    const next = new Set(permissions);
    if (on) next.add(code);
    else next.delete(code);
    setPermissions(next);
  }

  function onSave() {
    // R2C-17 and R2C-18: say what saving does before it happens, once; the second Save goes ahead
    const added = [...permissions].filter((p) => !(role?.permissions ?? []).includes(p));
    const next = locksMeOut(permissions)
      ? "You'll lose Manage roles and won't be able to undo this yourself."
      : system && added.length
        ? `All ${everyone} ${everyone === 1 ? "member" : "members"} will be able to ${listed(added.map((p) => (catalogue.find((c) => c.code === p)?.label ?? p).toLowerCase()))}, and so will everyone who joins.`
        : null;
    if (next && warning !== next) { setWarning(next); return; }
    const body = system ? { permissions: [...permissions] } : { name: name.trim(), color, permissions: [...permissions] };
    save.mutate({ roleId: role?.id, body }, {
      onSuccess: (saved) => {
        toast.success(role ? `${saved.name} saved.` : `${saved.name} created.`);
        onClose();
      },
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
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
              <Input id="role-name" maxLength={40} value={name} onChange={(event) => setName(event.target.value)} placeholder="Event lead" />
            </Field>
            <div role="radiogroup" aria-label="Colour" className="flex gap-2">
              {COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)}
                        className="size-7 rounded-full outline-hidden ring-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring aria-checked:ring-2 aria-checked:ring-foreground"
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
        {warning && <p role="alert" className="text-sm text-destructive-ink">{warning}</p>}
        <DialogFooter>
          {/* F1079-1: after a warning, the way back says what it does */}
          <Button variant="ghost" onClick={onClose}>{warning ? "Keep it" : "Cancel"}</Button>
          <Button disabled={(!system && !name.trim()) || save.isPending} onClick={onSave}>
            {warning ? "Save anyway" : role ? "Save" : "Create role"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Ana", "Ana and Bea", "Ana, Bea and Carl". */
function listed(names: string[]) {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function DeleteRoleDialog({ clubId, role, locksMeOut, onClose }: {
  clubId: string; role: ClubRole | null; locksMeOut: boolean; onClose: () => void;
}) {
  const remove = useDeleteRole(clubId);
  const shown = useLastNonNull(role);                          // keeps the name while the dialog fades out
  // R2C-16: who loses it, by name (the first few)
  const holders = useMembers(clubId, "", role?.id ?? shown?.id ?? undefined, !!(role ?? shown)?.memberCount);
  const names = (holders.data?.pages[0]?.items ?? []).map((m) => m.displayName ?? m.login ?? "").filter(Boolean);
  const count = shown?.memberCount ?? 0;
  const who = names.length === 0 ? `${count} ${count === 1 ? "member" : "members"}`
    : count <= 3 ? listed(names.slice(0, count))
      : `${names.slice(0, 3).join(", ")} and ${count - 3} more`;
  const description = count
    ? `${who} ${count === 1 ? "loses" : "lose"} it, and what it allowed.${locksMeOut ? " You'll lose Manage roles and won't be able to undo this yourself." : ""}`
    : "Nobody holds it.";
  return (
    <ConfirmDialog open={role !== null} onClose={onClose} title={`Delete ${shown?.name}?`}
                   description={description}
                   confirmLabel="Delete role" busyLabel="Deleting…"
                   onConfirm={() => {
                     const name = role?.name ?? "The role";
                     return remove.mutateAsync(role?.id ?? "").then(() => { toast.success(`${name} deleted.`); });
                   }} />
  );
}
