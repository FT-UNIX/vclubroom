import { CrownIcon, LockIcon, PlusIcon } from "lucide-react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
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
  type ClubPermission, type ClubRole, type PermissionInfo, useDeleteRole, useMembers, useMyMembership, usePermissions, useRoles, useSaveRole,
} from "./api";

/** "A, B and C" (CM2-2's lists). */
const andList = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
import { can } from "./can";
import { Checkbox } from "@/shared/ui/checkbox";
import { failureLine } from "@/shared/api/errors";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";
import { focusAfterRowRemoval } from "@/shared/lib/focusAfterRowRemoval";

/** S-2 (#1111): each swatch named, so a screen reader says "Green", never "#10b981". */
const SWATCHES = [
  { value: "#10b981", name: "Green" }, { value: "#3b82f6", name: "Blue" }, { value: "#8b5cf6", name: "Purple" },
  { value: "#ec4899", name: "Pink" }, { value: "#f97316", name: "Orange" }, { value: "#64748b", name: "Grey" },
];
const COLORS = SWATCHES.map((s) => s.value);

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
  const [viewing, setViewing] = useState<ClubRole | null>(null);   // RC-1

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
        <Button data-new-role="" onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" /> New role</Button>
      </div>
      <ul id="roles-list" aria-label="Roles" className="space-y-3">
        {roles.map((role) => (
          <li key={role.id} data-row-key={role.id}>
            <Card size="sm">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: role.color ?? "#64748b" }} />
                  {role.owner && <CrownIcon className="size-4 text-warning" aria-hidden="true" />}
                  {role.name}
                  <span className="text-sm font-normal text-muted-foreground">
                    {role.memberCount} {role.memberCount === 1 ? "member" : "members"}
                  </span>
                </CardTitle>
                {atMyLevel(role) ? (
                  // RC-1 (#1519, UXW-65): what it may do is still mine to read: View, read-only, with the line under it
                  <Button variant="outline" size="sm" onClick={() => setViewing(role)}>View</Button>
                ) : !role.owner && (
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setEditing(role)}>
                      {role.system ? "Edit permissions" : "Edit"}
                    </Button>
                    {!role.system && <Button variant="outline" size="sm" onClick={() => setDeleting(role)}>Delete…</Button>}
                  </div>
                )}
                {atMyLevel(role) && (
                  <p className="basis-full text-sm text-muted-foreground"><bdi translate="no">{role.name}</bdi> has every power you have, so only an owner can change it.</p>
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
                    // CM2-2: what I'd lose by taking a power off a role I hold (not an owner's worry: owners keep every power)
                    keptElsewhere={membership.owner ? null : new Set(roles.filter((r) => r.id !== (editing === "new" ? "" : editing.id)
                      && (membership.roles ?? []).some((mine) => mine.id === r.id)).flatMap((r) => r.permissions ?? []))}
                    mine={!membership.owner && editing !== "new" && (membership.roles ?? []).some((mine) => mine.id === editing.id)}
                    onClose={() => setEditing(null)} />
      )}
      {viewing && <RoleDialog clubId={clubId} role={viewing} catalogue={catalogue} held={held} viewOnly onClose={() => setViewing(null)} />}
      <DeleteRoleDialog clubId={clubId} role={deleting} onClose={() => setDeleting(null)}
                        // PT-2: the next role's first action, else New role
                        onDeleted={(id) => focusAfterRowRemoval(document.getElementById("roles-list"), id, () => document.querySelector<HTMLElement>("[data-new-role]"))} />
    </div>
  );
}

function RoleDialog({ clubId, role, catalogue, held, mine = false, keptElsewhere = null, viewOnly = false, onClose }: {
  clubId: string;
  /** RC-1 (#1519): a role at my level: what it may do, read-only, with Close only. */
  viewOnly?: boolean;
  role: ClubRole | null;
  catalogue: PermissionInfo[];
  held: Set<ClubPermission>;
  /** A role I hold (and I'm not an owner): taking a power off it may take it off me. */
  mine?: boolean;
  /** The powers my other roles give me anyway. */
  keptElsewhere?: Set<ClubPermission> | null;
  onClose: () => void;
}) {
  const [asking, setAsking] = useState<{ title: string; line: string; confirm: string; cancel: string } | null>(null);
  const save = useSaveRole(clubId);
  const [name, setName] = useState(role?.name ?? "");
  const [noName, setNoName] = useState(false);
  // #1674 (RG-1), #1704: a name the server refuses is said at the field, never "Someone changed this"
  const failures = useFieldFailures({
    words: { name: { required: "Give the role a name.", tooLong: "Use 40 characters or fewer." } },
    codes: { ROLE_NAME_TAKEN: ["name", "There's already a role with this name."] },
    ids: { name: "role-name" },
  });
  const nameError = noName ? "Give the role a name." : failures.errors.name;
  const [color, setColor] = useState(role?.color ?? COLORS[0]!);
  const [permissions, setPermissions] = useState<Set<ClubPermission>>(new Set(role?.permissions ?? []));
  const system = role?.system ?? false;
  // IV17-2 (#1385, PT-33): typed or ticked changes aren't dropped by Esc, Back or Cancel without asking
  const changed = !viewOnly && differs({ name, color, permissions: [...permissions].sort() },
    { name: role?.name ?? "", color: role?.color ?? COLORS[0]!, permissions: [...(role?.permissions ?? [])].sort() });
  const guard = useDiscardGuard({ changed, line: role ? `Your changes to ${isolate(role.name)} won't be saved.` : "The new role won't be created.", close: onClose });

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

  /** CM2-2: what saving does that deserves a question first, if anything. */
  function question() {
    const label = (code: ClubPermission) => catalogue.find((p) => p.code === code)?.label ?? code;
    const before = new Set(role?.permissions ?? []);
    if (mine) {
      const lost = [...before].filter((p) => !permissions.has(p) && held.has(p) && !keptElsewhere?.has(p));
      if (lost.length) {
        return { title: `Remove ${andList(lost.map(label))} from ${isolate(role?.name)}?`, confirm: "Remove it", cancel: "Keep it",
          line: `You'll lose ${andList(lost.map(label))} and won't be able to undo this yourself.` };
      }
    }
    if (system) {
      const added = [...permissions].filter((p) => !before.has(p));
      if (added.length) {
        const n = role?.memberCount ?? 0;
        return { title: "Change what every member can do?", confirm: "Save", cancel: "Cancel",
          line: `All ${n} ${n === 1 ? "member" : "members"} will be able to ${andList(added.map((p) => label(p).toLowerCase()))}, and so will everyone who joins.` };
      }
    }
    return null;
  }

  function onSave(confirmed = false) {
    setFailed(null);
    if (save.isPending) return;
    if (!system && !name.trim()) {                                 // SR-2 (PT-30): say what's missing, at the field
      setNoName(true);
      document.getElementById("role-name")?.focus();
      return;
    }
    const ask = confirmed ? null : question();
    if (ask) { setAsking(ask); return; }
    const body = system ? { permissions: [...permissions] } : { name: name.trim(), color, permissions: [...permissions] };
    save.mutate({ roleId: role?.id, body }, {
      onSuccess: (saved) => {
        toast.success(role ? `${isolate(saved.name)} saved.` : `${isolate(saved.name)} created.`);
        onClose();
      },
      onError: (error) => {
        if (!failures.show(error)) setFailed(failureLine(error, "save the role") || "Couldn't save the role. Try again.");
      },
    });
  }

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{viewOnly ? isolate(role?.name) : role ? `Edit ${isolate(role.name)}` : "New role"}</DialogTitle>
          <DialogDescription>
            {viewOnly ? `${isolate(role?.name)} has every power you have, so only an owner can change it.`
              : system ? "Every member holds this role: what you allow here, every member may do." : "Give it a name, a colour and what it may do."}
          </DialogDescription>
        </DialogHeader>
        {!system && !viewOnly && (
          <>
            <Field>
              <FieldLabel htmlFor="role-name">Name</FieldLabel>
              <Input id="role-name" maxLength={40} value={name} onChange={(event) => { setName(event.target.value); setNoName(false); failures.clear("name"); }} placeholder="Event lead"
                     aria-invalid={!!nameError || undefined} aria-describedby={nameError ? "role-name-error" : undefined} />
              {nameError && <p id="role-name-error" className="text-xs font-medium text-destructive-ink">{nameError}</p>}
            </Field>
            <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-2 pointer-coarse:gap-3">
              {SWATCHES.map(({ value: c, name: colourName }) => (
                <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={colourName} onClick={() => setColor(c)}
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
              <label key={p.code} className={`flex items-start gap-3 rounded-lg border p-2 text-sm ${mine ? "" : "text-muted-foreground"}`}>
                <Checkbox className="mt-1" checked={permissions.has(p.code!)} disabled={!mine || viewOnly}
 onCheckedChange={(checked) => toggle(p.code!, checked)} />
                <span>
                  <span className="block font-medium">{p.label}</span>
                  <span className="block text-muted-foreground">{p.description}{!mine && !viewOnly && " You don't have this permission yourself."}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        {failed && <p id={failedId} tabIndex={-1} role="alert" className="text-sm text-destructive-ink">{failed}</p>}
        <DialogFooter>
          {viewOnly ? <Button onClick={onClose}>Close</Button> : <>
            <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
            <Button busy={save.isPending} onClick={() => onSave()}>{role ? "Save" : "Create role"}</Button>
          </>}
        </DialogFooter>
      </DialogContent>
      {guard.confirm}
      {asking && (
        <ConfirmDialog action="save the role" open onClose={() => setAsking(null)} title={asking.title} description={asking.line}
                       confirmLabel={asking.confirm} cancelLabel={asking.cancel}
                       onConfirm={() => { setAsking(null); onSave(true); return Promise.resolve(); }} />
      )}
    </Dialog>
  );
}

function DeleteRoleDialog({ clubId, role, onClose, onDeleted }: { clubId: string; role: ClubRole | null; onClose: () => void; onDeleted?: (id: string) => void }) {
  const remove = useDeleteRole(clubId);
  const shown = useLastNonNull(role);                          // keeps the name while the dialog fades out
  // CM2-2 (UXM-203): the title names who loses it, "Mia, Rui and 4 others lose Approver."; they're told (PT-21)
  const holders = useMembers(role?.memberCount ? clubId : "", "", role?.id);
  const count = shown?.memberCount ?? 0;
  const names = (holders.data?.pages[0]?.items ?? []).slice(0, 2).map((m) => isolate((m.displayName ?? m.login ?? "").split(" ")[0]));
  const others = count - names.length;
  const who = !names.length ? `${count} ${count === 1 ? "member" : "members"}`
    : others > 0 ? `${names.join(", ")} and ${others} ${others === 1 ? "other" : "others"}` : andList(names);
  return (
    <ConfirmDialog action="delete the role" open={role !== null} onClose={onClose}
                   title={count ? `${who} ${count === 1 ? "loses" : "lose"} ${isolate(shown?.name)}.` : `Delete ${isolate(shown?.name)}?`}
                   description={count ? "They're told." : "Nobody holds it."}
                   confirmLabel="Delete role" busyLabel="Deleting…"
                   onConfirm={() => remove.mutateAsync(role?.id ?? "").then(() => { toast.success(`${isolate(shown?.name)} deleted.`); onDeleted?.(role?.id ?? ""); })} />
  );
}
