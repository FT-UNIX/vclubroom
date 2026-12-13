import { LockIcon } from "lucide-react";
import { NoResults } from "@/shared/ui/NoResults";
import { useRef, useState } from "react";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { formatDate } from "@/shared/lib/dates";
import { useDebounce } from "@/shared/lib/useDebounce";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { useLastNonNull } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type ClubPermission, type ClubRole, type Member, useAssignRoles, useMembers, useBlockMember, useMyMembership, useRemoveMember, useRoles } from "./api";
import { can, permissionsOf } from "./can";
import { RemoveWithReasonDialog } from "@/features/reports";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { Checkbox } from "@/shared/ui/checkbox";
import { useMe } from "@/features/auth";
import { failedLoad } from "@/shared/ui/failedLoad";
import { JoinButton } from "./JoinButton";

/**
 * /c/:slug/members (E07-S04): who is in the club, owners first, searchable. Holders of MEMBER_REMOVE remove members,
 * never owners (BR-05); holders of ROLE_MANAGE give out the club's custom roles (E13-S02). The club comes from the
 * outlet context (see JoinRequestsPage).
 */
export function MembersPage() {
  const club = useOutletContext<{ id?: string; name?: string; status?: string; joinPolicy?: string; slug?: string; hidden?: boolean }>();
  const clubId = club.id ?? "";
  const [text, setText] = useState("");
  const query = useDebounce(text, 300);
  const [roleId, setRoleId] = useState<string | undefined>(undefined);
  const { data: membership } = useMyMembership(clubId);
  const { data: roles } = useRoles(clubId, !!membership);
  const membersQuery = useMembers(clubId, query, roleId);
  const { data, isPending, error, hasNextPage, fetchNextPage, isFetchingNextPage } = membersQuery;
  const [removing, setRemoving] = useState<Member | null>(null);
  const [blocking, setBlocking] = useState<Member | null>(null);
  const [assigning, setAssigning] = useState<Member | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const { data: me } = useMe();
  // #1079 review: nothing changes in a club that isn't active (archived, pending), and nobody acts on their own row
  const active = club.status === undefined || club.status === "ACTIVE";
  const canRemove = active && can(membership, "MEMBER_REMOVE");
  const canAssign = active && can(membership, "ROLE_MANAGE");
  // MB-1 (#1079): the server only lets me act on someone whose roles are all within my permissions (as the Roles
  // dialog's `within`); owners always can. Until the roles are in, nobody's buttons show. F1079-1: Roles… too.
  function actsOn(member: Member) {
    if (member.owner || member.userId === me?.id) return false;
    if (membership?.owner) return true;
    const held = new Set(membership?.permissions ?? []);
    const byId = new Map((roles ?? []).map((role) => [role.id, role]));
    return !!roles && (member.roles ?? []).every((role) => {
      const full = byId.get(role.id);
      return !!full && (full.permissions ?? []).every((p) => held.has(p));
    });
  }
  const removable = (member: Member) => canRemove && actsOn(member);
  const assignable = (member: Member) => canAssign && actsOn(member);
  /** Why a manager sees no buttons on a row (R2C-1, from the club management branch): someone who can do more. */
  const above = (member: Member) => (canAssign || canRemove) && !member.owner && member.userId !== me?.id
    && !membership?.owner && !!roles && !actsOn(member);
  const filters = (roles ?? []).filter((role) => role.name !== "Member" && (role.memberCount ?? 0) > 0);
  const members = data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const total = data?.pages[0]?.totalElements ?? 0;

  if (error instanceof ApiError && error.status === 403) {
    // LS-2: the way in, right where it's needed
    return <EmptyState icon={LockIcon} title="Members only" description="Join the club to see who is in it."
                       action={<JoinButton club={{ id: clubId, name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />} />;
  }
  return (
    <>
      <PageHeader level={2} title="Members" description={data ? `${total} ${total === 1 ? "member" : "members"}${query.trim() ? " found" : ""}` : undefined} />
      <Input type="search" aria-label="Search members" placeholder="Name or login…" className="mb-4 max-w-sm"
             value={text} onChange={(event) => setText(event.target.value)} />
      {filters.length > 0 && (
        <div role="group" aria-label="Show members with a role" className="mb-4 flex flex-wrap gap-2">
          {[{ id: undefined, name: "Everyone" }, ...filters].map((role) => (
            <Button key={role.id ?? "all"} size="sm" variant={roleId === role.id ? "default" : "outline"} aria-pressed={roleId === role.id}
                    onClick={() => setRoleId(role.id)}>
              {role.name}
            </Button>
          ))}
        </div>
      )}
      {isPending ? (
        <Skeleton className="h-40" aria-hidden="true" />
      ) : failedLoad(membersQuery, "the members") ?? (members.length === 0 ? (
        <NoResults query={text} onClear={() => setText("")}
                   wider={text.trim().length >= 2 ? { label: `Search everyone for “${text.trim()}”`, to: `/people/discover?q=${encodeURIComponent(text.trim())}` } : undefined} />
      ) : (
        <ul ref={list} tabIndex={-1} aria-label="Members" className="divide-y rounded-xl border outline-hidden">
          {members.map((member) => {
            return (
            <li key={member.userId} className="flex flex-wrap items-center gap-3 p-3">
              <ClubAvatar name={member.displayName ?? ""} url={member.avatarUrl} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">
                  <PersonLink login={member.login} name={member.displayName} className="font-medium" /><AccountLabel label={member.label} /> <span className="text-muted-foreground">@{member.login}</span>
                </p>
                {member.joinedAt && <p className="text-xs text-muted-foreground">Joined {formatDate(member.joinedAt)}</p>}
              </div>
              <div className="flex flex-wrap gap-1">
                {member.roles?.filter((role) => role.name !== "Member").map((role) => (
                  <Badge key={role.id} variant={role.system ? "default" : "secondary"}>{role.name}</Badge>
                ))}
              </div>
              {above(member) && <span className="text-xs text-muted-foreground">Has powers you don't have</span>}
              {assignable(member) && (
                <Button variant="ghost" size="sm" aria-label={`Roles of ${member.displayName}`} onClick={() => setAssigning(member)}>
                  Roles
                </Button>
              )}
              {removable(member) && (
                <Button variant="ghost" size="sm" aria-label={`Remove ${member.displayName}`} onClick={() => setRemoving(member)}>
                  Remove
                </Button>
              )}
              {removable(member) && (
                // U-160 A (#1185): next to Remove; keeps them out until someone unblocks them
                <Button variant="ghost" size="sm" className="text-destructive" aria-label={`Remove and block ${member.displayName}`} onClick={() => setBlocking(member)}>
                  Remove and block…
                </Button>
              )}
            </li>
            );
          })}
        </ul>
      ))}
      {hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="outline" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {isFetchingNextPage ? "Loading…" : "More members"}
          </Button>
        </div>
      )}
      {/* R2C-39: the removed row is gone, so focus goes to the list rather than the page */}
      <RemoveMemberDialog clubId={clubId} clubName={club.name} member={removing} onClose={() => setRemoving(null)}
                          onRemoved={() => setTimeout(() => list.current?.focus())} />
      <BlockMemberDialog clubId={clubId} clubName={club.name} member={blocking} onClose={() => setBlocking(null)} />
      {assigning && (
        <AssignRolesDialog clubId={clubId} member={assigning} held={new Set(membership?.permissions ?? [])} roles={roles}
                           onClose={() => setAssigning(null)} />
      )}
    </>
  );
}

function BlockMemberDialog({ clubId, clubName, member, onClose }: {
  clubId: string;
  clubName?: string;
  member: Member | null;
  onClose: () => void;
}) {
  const block = useBlockMember(clubId);
  const queryClient = useQueryClient();
  const shown = useLastNonNull(member);
  const club = clubName ?? "the club";
  return (
    <RemoveWithReasonDialog open={member !== null} onClose={onClose} title={`Remove and block ${shown?.displayName}?`}
                   description={`They leave ${club} and can't join or ask to join again until someone unblocks them in Club settings › Blocked. What they posted stays.`}
                   confirmLabel="Remove and block"
                   onConfirm={(removal) => block.mutateAsync({ userId: member?.userId ?? "", removal })
                     .then(() => { toast.success(`${shown?.displayName} was removed and blocked.`); }, refreshIfAbove(queryClient, clubId))} />
  );
}

function RemoveMemberDialog({ clubId, clubName, member, onClose, onRemoved }: {
  clubId: string;
  clubName?: string;
  member: Member | null;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const remove = useRemoveMember(clubId);
  const queryClient = useQueryClient();
  const shown = useLastNonNull(member);                        // keeps the name while the dialog fades out
  return (
    <RemoveWithReasonDialog open={member !== null} onClose={onClose} title={`Remove ${shown?.displayName} from ${clubName ?? "the club"}?`}
                   description="What they posted stays. They can join again (with approval, if the club asks for it)."
                   confirmLabel="Remove"
                   onConfirm={(removal) => remove.mutateAsync({ userId: member?.userId ?? "", removal })
                     .then(() => { toast.success(`${shown?.displayName} was removed.`); onRemoved(); }, refreshIfAbove(queryClient, clubId))} />
  );
}

/**
 * Which custom roles a member holds. Only members whose every permission I hold get here (R2C-1/R2C-2, BR-14b, R2-D2
 * A), so every role they hold is one I may take away; a role that can do more than me can't be given.
 */
function AssignRolesDialog({ clubId, member, held, roles: clubRoles, onClose }: {
  clubId: string;
  member: Member;
  held: Set<ClubPermission>;
  roles: ClubRole[] | undefined;
  onClose: () => void;
}) {
  const { data: me } = useMe();
  const [warned, setWarned] = useState(false);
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

  // R2C-17: taking Manage roles from myself shuts me out of this at once; say so before it happens
  const mine = me?.id !== undefined && me.id === member.userId;
  const after = permissionsOf({ ...member, roles: (clubRoles ?? []).filter((role) => chosen.has(role.id)
    || (role.system && (member.roles ?? []).some((h) => h.id === role.id))) }, clubRoles);
  const locksMeOut = mine && !member.owner && !!after && !after.has("ROLE_MANAGE");

  function onSave() {
    if (locksMeOut && !warned) { setWarned(true); return; }
    assign.mutate({ userId: member.userId!, roleIds: [...chosen].filter((id): id is string => !!id) }, {
      onSuccess: () => {
        toast.success(`Roles of ${member.displayName} saved.`);
        onClose();
      },
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Roles of {member.displayName}</DialogTitle>
          <DialogDescription>Everyone is a Member. Owners are made by other owners.</DialogDescription>
        </DialogHeader>
        {custom.length === 0
          ? <p className="text-sm text-muted-foreground">The club has no custom roles yet: create them in Settings › Roles.</p>
          : (
            <fieldset className="space-y-2">
              <legend className="sr-only">Custom roles</legend>
              {custom.map((role) => {
                const allowed = within(role);
                return (
                  <label key={role.id} className={`flex items-center gap-3 rounded-lg border p-2 text-sm ${allowed ? "" : "opacity-60"}`}>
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
        {warned && locksMeOut && (
          <p role="alert" className="text-sm text-destructive-ink">You'll lose Manage roles and won't be able to undo this yourself.</p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{warned && locksMeOut ? "Keep it" : "Cancel"}</Button>
          <Button disabled={assign.isPending || custom.length === 0} onClick={onSave}>
            {warned && locksMeOut ? "Save anyway" : "Save roles"}
          </Button>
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
