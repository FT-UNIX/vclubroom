import { LockIcon, UsersIcon } from "lucide-react";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { useState } from "react";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import { can, useMyMembership, UserPicker } from "@/features/membership";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Input } from "@/shared/ui/input";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type ClubGroup, useSpacesOnlyFor, useClubGroups, useDeleteGroup, useGroupMembers, useGroupMembership, useSaveGroup } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { isolate } from "@/shared/lib/bidi";
import { focusAfterRowRemoval } from "@/shared/lib/focusAfterRowRemoval";

/** #1519: a group that opens spaces I can't see is someone else's to change (GROUP_GIVES_MORE_THAN_YOU_HAVE). */
const beyondMe = (group?: ClubGroup | null) =>
  `${isolate(group?.name ?? "This group")} opens spaces you can't see, so only an owner or someone who can see every space it opens can change it.`;
const refusals = (group?: ClubGroup | null) => ({ GROUP_GIVES_MORE_THAN_YOU_HAVE: beyondMe(group) });

/**
 * Club settings › Groups (E13-S03, GROUP_MANAGE): named sets of members, like "Board". Groups grant no permissions:
 * they only open spaces to some members (Settings › Spaces). The club comes from the outlet context.
 */
export function GroupsSettings() {
  const club = useOutletContext<{ id?: string }>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const allowed = can(membership, "GROUP_MANAGE");
  const groupsQuery = useClubGroups(allowed ? clubId : "");
  const groups = groupsQuery.data;
  const save = useSaveGroup(clubId);
  const [name, setName] = useState("");
  const [noName, setNoName] = useState(false);
  const [deleting, setDeleting] = useState<ClubGroup | null>(null);
  // #1704, #1674 (RG-1): a name the server refuses is said at the field, never "Someone changed this"
  const failures = useFieldFailures({
    words: { name: { required: "Give the group a name.", tooLong: "Use 80 characters or fewer." } },
    codes: { GROUP_NAME_TAKEN: ["name", "There's already a group with this name."] },
    ids: { name: "new-group-name" },
  });
  const nameError = noName ? "Give the group a name." : failures.errors.name;

  // PT-18, #1137: a failed load says so, with Try again, before any spinner or empty state
  const failed = failedLoad([membershipQuery, groupsQuery], "groups");
  if (failed) return failed;
  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    return <EmptyState icon={LockIcon} title="Only group managers see this" description="Ask an owner for a role with the Manage groups permission." />;
  }
  if (!groups) return <FullPageSpinner />;


  function onCreate(event: React.FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    if (!name.trim()) {                                            // SR-2 (PT-30): say what's missing, at the field
      setNoName(true);
      document.getElementById("new-group-name")?.focus();
      return;
    }
    save.mutate({ name: name.trim() }, {
      onSuccess: (group) => {
        toast.success(`${isolate(group.name)} created.`);
        setName("");
      },
      onError: (error) => { if (!failures.show(error)) toastError(error, "create the group"); },
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Groups open spaces to some members only (Settings › Spaces). They grant no permissions.
      </p>
      <form onSubmit={onCreate} className="flex flex-wrap gap-2">
        <Input id="new-group-name" aria-label="New group name" placeholder="Board, Robotics team…" maxLength={80} className="max-w-xs"
               value={name} onChange={(event) => { setName(event.target.value); setNoName(false); failures.clear("name"); }}
               aria-invalid={!!nameError || undefined} aria-describedby={nameError ? "new-group-name-error" : undefined} />
        <Button type="submit" aria-disabled={save.isPending || undefined}>Create group</Button>
        {nameError && <p id="new-group-name-error" className="basis-full text-xs font-medium text-destructive-ink">{nameError}</p>}
      </form>
      {groups.length === 0
        ? <EmptyState icon={UsersIcon} title="No groups yet" description="Create one, then add members to it." />
        : (
          <ul id="groups-list" aria-label="Groups" className="space-y-3">
            {groups.map((group) => (
              <li key={group.id} data-row-key={group.id}><GroupCard clubId={clubId} group={group} onDelete={() => setDeleting(group)} /></li>
            ))}
          </ul>
        )}
      <DeleteGroupDialog clubId={clubId} group={deleting} onClose={() => setDeleting(null)}
                         // PT-2: the next group's first action, else the new group's name
                         onDeleted={(id) => focusAfterRowRemoval(document.getElementById("groups-list"), id, () => document.querySelector<HTMLElement>('input[aria-label="New group name"]'))} />
    </div>
  );
}

function GroupCard({ clubId, group, onDelete }: { clubId: string; group: ClubGroup; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const count = group.memberCount ?? 0;
  const readOnly = group.canEdit === false;                        // #1519: the server says so per group
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>{group.name}</CardTitle>
          <CardDescription>{count} {count === 1 ? "member" : "members"}{group.description && <> · <span dir="auto">{group.description}</span></>}</CardDescription>
          {readOnly && <p className="mt-1 text-xs text-muted-foreground">{beyondMe(group)}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide members" : "Members"}
          </Button>
          {!readOnly && <Button variant="outline" size="sm" onClick={onDelete}>Delete…</Button>}
        </div>
      </CardHeader>
      {open && <CardContent><GroupMembers clubId={clubId} group={group} readOnly={readOnly} /></CardContent>}
    </Card>
  );
}

/** The group's members, each removable, and a member search to add more (owners included). */
function GroupMembers({ clubId, group, readOnly }: { clubId: string; group: ClubGroup; readOnly: boolean }) {
  const groupId = group.id ?? "";
  const { data: members } = useGroupMembers(clubId, groupId);
  const membership = useGroupMembership(clubId, groupId);
  const undo = useUndoable();                                   // E57-S03: removing someone offers Undo

  function add(userId: string, name?: string) {
    membership.mutate({ userId, add: true }, {
      onSuccess: () => toast.success(`${isolate(name)} added to ${isolate(group.name)}.`),
      onError: (error) => toastError(error, "add them to the group", { known: refusals(group) }),
    });
  }

  function remove(userId: string, name?: string) {
    undo.run(userId, { action: "remove them from the group",
      message: `${isolate(name)} removed from ${isolate(group.name)}.`,
      commit: () => membership.mutateAsync({ userId, add: false }), known: refusals(group),
    });
  }
  const shown = (members ?? []).filter(({ user }) => !undo.isHidden(user?.id ?? ""));

  return (
    <div className="space-y-3">
      {shown.length > 0 && (
        <ul aria-label={`Members of ${isolate(group.name)}`} className="divide-y rounded-lg border">
          {shown.map(({ user }) => (
            <li key={user?.id} className="flex items-center gap-3 p-2 text-sm">
              <ClubAvatar name={user?.displayName ?? ""} url={user?.avatarUrl} size="sm" />
              <span className="min-w-0 flex-1 line-clamp-2 break-words">{user?.displayName} <span className="text-muted-foreground">@{user?.login}</span></span>
              {!readOnly && <Button variant="ghost" size="sm" aria-label={`Remove from group: ${isolate(user?.displayName)}`}
                      onClick={() => remove(user?.id ?? "", user?.displayName)}>Remove from group</Button>}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && <UserPicker clubId={clubId} includeOwners label={`Add a member to ${isolate(group.name)}`} value={null}
                  onChange={(picked) => { if (picked?.id) add(picked.id, picked.displayName); }} />}
    </div>
  );
}

function DeleteGroupDialog({ clubId, group, onClose, onDeleted }: { clubId: string; group: ClubGroup | null; onClose: () => void; onDeleted?: (id: string) => void }) {
  const remove = useDeleteGroup(clubId);
  const shown = useLastNonNull(group);                         // keeps its name while the dialog fades out
  // CM2-4 (#1079): it names what it closes, or says nothing does
  const { data: closes } = useSpacesOnlyFor(clubId, group?.id);
  const named = (closes ?? []).map((name) => isolate(name));
  const what = named.length <= 1 ? named.join("") : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
  return (
    <ConfirmDialog action="delete the group" open={group !== null} onClose={onClose} title={`Delete ${isolate(shown?.name)}?`}
                   description={!closes ? "Checking which spaces it opens…" : named.length
                     ? `${what} will be readable only by owners and space managers.` : "No space is open only to this group, so nothing closes."}
                   confirmLabel="Delete group" busyLabel="Deleting…" known={refusals(shown)}
                   onConfirm={() => remove.mutateAsync(group?.id ?? "").then(() => { toast.success(`${isolate(shown?.name)} deleted.`); onDeleted?.(group?.id ?? ""); })} />
  );
}
