import { LockIcon, UsersIcon } from "lucide-react";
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
import { type ClubGroup, useClubGroups, useDeleteGroup, useGroupMembers, useGroupMembership, useSaveGroup, useSpacesOfClub } from "./api";
import { failedLoad } from "@/shared/ui/failedLoad";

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
  const [deleting, setDeleting] = useState<ClubGroup | null>(null);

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
    save.mutate({ name: name.trim() }, {
      onSuccess: (group) => {
        toast.success(`${group.name} created.`);
        setName("");
      },
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {/* R2C-10: only point to a tab the viewer has */}
        Groups open spaces to some members only{can(membership, "SPACE_MANAGE") ? " (Settings › Spaces)" : ""}. They grant no permissions.
      </p>
      <form onSubmit={onCreate} className="flex flex-wrap gap-2">
        <Input aria-label="New group name" placeholder="Board, Robotics team…" maxLength={80} className="max-w-xs"
               value={name} onChange={(event) => setName(event.target.value)} />
        <Button type="submit" disabled={!name.trim() || save.isPending}>Create group</Button>
      </form>
      {groups.length === 0
        ? <EmptyState icon={UsersIcon} title="No groups yet" description="Create one, then add members to it." />
        : (
          <ul aria-label="Groups" className="space-y-3">
            {groups.map((group) => (
              <li key={group.id}><GroupCard clubId={clubId} group={group} onDelete={() => setDeleting(group)} /></li>
            ))}
          </ul>
        )}
      <DeleteGroupDialog clubId={clubId} group={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function GroupCard({ clubId, group, onDelete }: { clubId: string; group: ClubGroup; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const count = group.memberCount ?? 0;
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle>{group.name}</CardTitle>
          <CardDescription>{count} {count === 1 ? "member" : "members"}{group.description && ` · ${group.description}`}</CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide members" : "Members"}
          </Button>
          <Button variant="outline" size="sm" onClick={onDelete}>Delete…</Button>
        </div>
      </CardHeader>
      {open && <CardContent><GroupMembers clubId={clubId} group={group} /></CardContent>}
    </Card>
  );
}

/** The group's members, each removable, and a member search to add more (owners included). */
function GroupMembers({ clubId, group }: { clubId: string; group: ClubGroup }) {
  const groupId = group.id ?? "";
  const { data: members } = useGroupMembers(clubId, groupId);
  const membership = useGroupMembership(clubId, groupId);
  const undo = useUndoable();                                   // E57-S03: removing someone offers Undo

  function add(userId: string, name?: string) {
    membership.mutate({ userId, add: true }, {
      onSuccess: () => toast.success(`${name} added to ${group.name}.`),
      onError: (error) => toast.error(error.message),
    });
  }

  function remove(userId: string, name?: string) {
    undo.run(userId, {
      message: `${name} removed from ${group.name}.`,
      commit: () => membership.mutateAsync({ userId, add: false }),
    });
  }
  const shown = (members ?? []).filter(({ user }) => !undo.isHidden(user?.id ?? ""));

  return (
    <div className="space-y-3">
      {shown.length > 0 && (
        <ul aria-label={`Members of ${group.name}`} className="divide-y rounded-lg border">
          {shown.map(({ user }) => (
            <li key={user?.id} className="flex items-center gap-3 p-2 text-sm">
              <ClubAvatar name={user?.displayName ?? ""} url={user?.avatarUrl} size="sm" />
              <span className="min-w-0 flex-1 truncate">{user?.displayName} <span className="text-muted-foreground">@{user?.login}</span></span>
              <Button variant="ghost" size="sm" aria-label={`Remove ${user?.displayName} from the group`}
                      onClick={() => remove(user?.id ?? "", user?.displayName)}>Remove from group</Button>
            </li>
          ))}
        </ul>
      )}
      <UserPicker clubId={clubId} includeOwners label={`Add a member to ${group.name}`} value={null}
                  onChange={(picked) => { if (picked?.id) add(picked.id, picked.displayName); }} />
    </div>
  );
}

const sameOnly = (ids: string[] | undefined, id: string | undefined) => !!id && ids?.length === 1 && ids[0] === id;

/** "Board room", "Board room and Finance", "Board room, Finance and Lounge". */
function listed(names: string[]) {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function DeleteGroupDialog({ clubId, group, onClose }: { clubId: string; group: ClubGroup | null; onClose: () => void }) {
  const remove = useDeleteGroup(clubId);
  const shown = useLastNonNull(group);                         // keeps its name while the dialog fades out
  // load-state: an optional line in the confirm (the spaces it closes); without it the dialog still deletes
  const { data: spaces = [] } = useSpacesOfClub(clubId, group !== null);
  // R2C-20: which spaces it closes (those open to this group only, among the ones I can see), and for how many people
  const closing = spaces.filter((space) => !space.archived
    && ((space.readLevel === "GROUPS" && sameOnly(space.readGroupIds, shown?.id)) || (space.writeLevel === "GROUPS" && sameOnly(space.writeGroupIds, shown?.id))))
    .map((space) => space.name ?? "");
  const people = shown?.memberCount ?? 0;
  const description = closing.length
    ? `${listed(closing)} ${closing.length === 1 ? "closes" : "close"} for ${people} ${people === 1 ? "person" : "people"} until a space manager picks another audience.`
    : "Spaces open only to this group close for its members until a space manager picks another audience.";
  return (
    <ConfirmDialog open={group !== null} onClose={onClose} title={`Delete ${shown?.name}?`}
                   description={description}
                   confirmLabel="Delete group" busyLabel="Deleting…"
                   onConfirm={() => {
                     const name = group?.name ?? "The group";
                     return remove.mutateAsync(group?.id ?? "").then(() => { toast.success(`${name} deleted.`); });
                   }} />
  );
}
