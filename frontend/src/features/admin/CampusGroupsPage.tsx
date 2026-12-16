import { PlusIcon, RefreshCwIcon, UsersIcon, XIcon } from "lucide-react";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { toastError } from "@/shared/ui/toastError";
import { useState } from "react";
import { toast } from "sonner";
import { UserPicker } from "@/features/membership";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useUndoable } from "@/shared/ui/useUndoable";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field, FieldError, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { Loading } from "@/shared/ui/Loading";
import { failedLoad } from "@/shared/ui/failedLoad";
import {
  type CampusGroup, useAdminCampusGroups, useCampusGroupMembers, useCampusGroupMembership, useDeleteCampusGroup, useSaveCampusGroup,
} from "./api";
import { isolate } from "@/shared/lib/bidi";

const memberCount = (n = 0) => `${n} ${n === 1 ? "member" : "members"}`;

/**
 * /admin/campus-groups (E15-S03): campus-wide groups that clubs can open spaces to. Manual ones ("Tutors", "BDE") are
 * created, renamed and filled here; synced ones follow 42 profiles at each login (E13-S04) and are read-only.
 */
export function CampusGroupsPage() {
  const groupsQuery = useAdminCampusGroups();
  const { data: groups, isPending } = groupsQuery;
  const [editing, setEditing] = useState<CampusGroup | "new" | null>(null);
  const manual = groups?.filter((g) => !g.synced) ?? [];
  const synced = groups?.filter((g) => g.synced) ?? [];

  return (
    <>
      <PageHeader title="Campus groups" actions={<Button onClick={() => setEditing("new")}><PlusIcon aria-hidden="true" /> New group</Button>} />
  {isPending && <Loading label="Loading campus groups…"><Skeleton className="h-24" /></Loading>}
  {/* #1064 AC-6: a failed load never reads as "No manual groups yet" */}
  {failedLoad(groupsQuery, "the campus groups")}
  <section aria-labelledby="manual-heading" className="mb-8 space-y-3">
  <h2 id="manual-heading" className="text-lg font-semibold">Manual groups</h2>
  {groups && manual.length === 0 && <EmptyState icon={UsersIcon} title="No manual groups yet" description="Create one for staff, tutors or a student association." />}
  <ul className="space-y-3">{manual.map((group) => <li key={group.id}><ManualGroupCard group={group} onEdit={() => setEditing(group)} /></li>)}</ul>
  </section>
  <section aria-labelledby="synced-heading" className="space-y-3">
  <h2 id="synced-heading" className="text-lg font-semibold">Synced from 42</h2>
  <p className="text-sm text-muted-foreground">Campus, pool, cursus and alumni groups, kept up to date at each 42 login.</p>
  {groups && synced.length === 0 && <p className="text-sm text-muted-foreground">None yet: they appear as students log in with 42.</p>}
  {synced.length > 0 && <ul className="divide-y rounded-xl border">
    {synced.map((group) => (
        <li key={group.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
      <span className="flex min-w-0 items-center gap-2 break-words"><RefreshCwIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> {group.name}</span>
        <span className="shrink-0 text-muted-foreground">{memberCount(group.memberCount)}</span>
  </li>
  ))}
    </ul>}
    </section>
    {editing !== null && <GroupDialog group={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
    );
    }

    function ManualGroupCard({ group, onEdit }: { group: CampusGroup; onEdit: () => void }) {
      const [open, setOpen] = useState(false);
      const [deleting, setDeleting] = useState(false);
      const remove = useDeleteCampusGroup();
      return (
        <Card size="sm">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
        <CardTitle className="flex items-center gap-2">{group.name}<Badge variant="secondary">{memberCount(group.memberCount)}</Badge></CardTitle>
      {group.description && <CardDescription dir="auto">{group.description}</CardDescription>}
          </div>
          <div className="flex flex-wrap gap-1">
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide members" : "Members"}</Button>
      <Button variant="ghost" size="sm" onClick={onEdit}>Rename</Button>
        <Button variant="outline" size="sm" onClick={() => setDeleting(true)}>Delete…</Button>
      </div>
      </CardHeader>
      {open && <CardContent><Members group={group} /></CardContent>}
      {/* #1251 (R9A-7): it names the group and how many are in it. F384-6: no reason asked until the backend takes one in
          a body (a reason never goes in a URL, and the server dropped it anyway) */}
      <ConfirmDialog action="delete the group" open={deleting} onClose={() => setDeleting(false)} title={`Delete ${isolate(group.name)}?`} confirmLabel="Delete group" busyLabel="Deleting…"
      description={`${memberCount(group.memberCount)}. Spaces that let this group in stop doing so; if it was a rule's only group, nobody passes that rule until it is changed.`}
      onConfirm={() => remove.mutateAsync({ groupId: group.id ?? "" })} />
      </Card>
    );
    }

      function Members({ group }: { group: CampusGroup }) {
        const groupId = group.id ?? "";
        const membersQuery = useCampusGroupMembers(groupId, true);
        const members = membersQuery.data ?? [];
        const membership = useCampusGroupMembership(groupId);
        const undo = useUndoable();                             // E57-S03: removing someone offers Undo
        const shown = members.filter(({ user }) => !undo.isHidden(user?.id ?? ""));

        function add(userId: string, name?: string) {
          membership.mutate({ userId, member: true }, {
            onSuccess: () => toast.success(`${isolate(name ?? "They")} joined ${isolate(group.name)}.`),
            onError: (error) => toastError(error, "add them to the group"),
          });
        }

        function remove(userId: string, name?: string) {
          undo.run(userId, { action: "remove them from the group",
            message: `${isolate(name ?? "They")} removed from ${isolate(group.name)}.`,
            commit: () => membership.mutateAsync({ userId, member: false }),
          });
        }

        const failed = failedLoad(membersQuery, "the members", { compact: true });   // never "Nobody yet" after a failure
        if (failed) return failed;
        return (
          <div className="space-y-3">
            {/* #1064 AC-6: "Nobody yet." only once the members have loaded */}
            {membersQuery.isPending ? <Skeleton className="h-8" />
              : shown.length === 0
                ? <p className="text-sm text-muted-foreground">Nobody yet.</p>
      : (
          <ul aria-label={`Members of ${isolate(group.name)}`} className="flex flex-wrap gap-2 pointer-coarse:gap-x-3 pointer-coarse:gap-y-4">
          {shown.map(({ user }) => (
              <li key={user?.id} className="flex items-center gap-1.5 rounded-full border py-0.5 pr-1 pl-0.5 text-sm">
        <ClubAvatar name={user?.displayName ?? ""} url={user?.avatarUrl} size="sm" />
          {user?.displayName}
        <Button variant="ghost" size="icon-xs" aria-label={`Remove ${isolate(user?.displayName)} from ${isolate(group.name)}`} onClick={() => remove(user?.id ?? "", user?.displayName)}><XIcon /></Button>
        </li>
      ))}
        </ul>
      )}
        <UserPicker label={`Add someone to ${isolate(group.name)}`} value={null}
        onChange={(picked) => { if (picked?.id) add(picked.id, picked.displayName); }} />
        </div>
      );
      }

      function GroupDialog({ group, onClose }: { group: CampusGroup | null; onClose: () => void }) {
        const save = useSaveCampusGroup();
        const [name, setName] = useState(group?.name ?? "");
        const [description, setDescription] = useState(group?.description ?? "");
        const [noName, setNoName] = useState(false);                     // #1702 (PT-30): said at the field
        // IV17-2 (#1385, PT-33): typed changes aren't dropped by Esc, Back or Cancel without asking
        const guard = useDiscardGuard({ changed: differs({ name, description }, { name: group?.name ?? "", description: group?.description ?? "" }),
          line: group ? `Your changes to ${isolate(group.name)} won't be saved.` : "The new group won't be created.", close: onClose });
        // #1704, #1674 (RG-1): what the server refuses is said at its field, never "Someone changed this"
        const failures = useFieldFailures({
          words: { name: { required: "Give the group a name.", tooLong: "Use 80 characters or fewer." }, description: { tooLong: "Use 500 characters or fewer." } },
          codes: { GROUP_NAME_TAKEN: ["name", "There's already a group with this name."] },
          ids: { name: "campus-group-name", description: "campus-group-description" },
        });
        const nameError = noName ? "Give the group a name." : failures.errors.name;

        function onSave() {
          if (save.isPending) return;
          if (!name.trim()) { setNoName(true); document.getElementById("campus-group-name")?.focus(); return; }
          save.mutate({ groupId: group?.id, name: name.trim(), description: description.trim() }, {
            onSuccess: () => onClose(),
            onError: (error) => { if (!failures.show(error)) toastError(error, "save the group"); },
          });
        }

        return (
          <Dialog open onOpenChange={guard.onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{group ? `Rename ${isolate(group.name)}` : "New campus group"}</DialogTitle>
        <DialogDescription>Clubs can open their spaces to it in Settings › Spaces.</DialogDescription>
        </DialogHeader>
        <Field>
        <FieldLabel htmlFor="campus-group-name">Name</FieldLabel>
          <Input id="campus-group-name" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); setNoName(false); failures.clear("name"); }} placeholder="Tutors"
                 aria-invalid={!!nameError || undefined} aria-describedby={nameError ? "campus-group-name-error" : undefined} />
          {nameError && <p id="campus-group-name-error" className="text-xs font-medium text-destructive-ink">{nameError}</p>}
        </Field>
        <Field>
        <FieldLabel htmlFor="campus-group-description">Description (optional)</FieldLabel>
          <Input id="campus-group-description" maxLength={500} value={description} onChange={(e) => { setDescription(e.target.value); failures.clear("description"); }} />
          {failures.errors.description && <FieldError>{failures.errors.description}</FieldError>}
        </Field>
        <DialogFooter>
        <Button variant="ghost" onClick={guard.requestClose}>Cancel</Button>
          <Button busy={save.isPending} onClick={onSave}>{group ? "Save" : "Create group"}</Button>
          </DialogFooter>
          </DialogContent>
          {guard.confirm}
          </Dialog>
      );
      }
