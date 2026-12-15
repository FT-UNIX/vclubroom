import { LockIcon } from "lucide-react";
import { NoResults } from "@/shared/ui/NoResults";
import { useId, useRef, useState, useEffect } from "react";
import { useOutletContext, useSearchParams } from "@/shared/navigation";
import { focusAfterRowRemoval } from "@/shared/lib/focusAfterRowRemoval";
import { cn } from "@/shared/lib/utils";
import { toast } from "sonner";
import { ApiError, failureLine } from "@/shared/api/errors";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { formatDate } from "@/shared/lib/dates";
import { useDebounce } from "@/shared/lib/useDebounce";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { ConfirmDialog, useLastNonNull } from "@/shared/ui/ConfirmDialog";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type ClubPermission, type ClubRole, type Member, useAssignRoles, useMembers, useBlockMember, useMyMembership, useRemoveMember, useRoles } from "./api";
import { can } from "./can";
import { membershipKeys } from "./keys";
import { RemoveWithReasonDialog } from "@/features/reports";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { Checkbox } from "@/shared/ui/checkbox";
import { failedLoad } from "@/shared/ui/failedLoad";
import { JoinButton } from "./JoinButton";
import { useMe } from "@/features/auth";
import { isolate } from "@/shared/lib/bidi";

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
  const { data: membership } = useMyMembership(clubId);
  // CM2-2 (#1079): the Role filter, by the role's name in the address (/members?role=moderator, from a settings row)
  const [params, setParams] = useSearchParams();
  const { data: clubRoles } = useRoles(clubId, !!membership?.member);
  const roleParam = (params.get("role") ?? "").toLowerCase();
  const role = roleParam ? clubRoles?.find((r) => (r.name ?? "").toLowerCase() === roleParam) : undefined;
  const chooseRole = (name: string) => setParams((p) => { if (name) p.set("role", name.toLowerCase()); else p.delete("role"); return p; }, { replace: true });
  const membersQuery = useMembers(clubId, query, role?.id);
  const list = useRef<HTMLUListElement>(null);
  const headingId = useId();
  // PT-2: a confirmed removal moves focus to the next row's first action, else the heading
  const removed = (member: Member | null) => focusAfterRowRemoval(list.current, member?.userId ?? "", () => document.getElementById(headingId));
  const { data, isPending, error, hasNextPage, fetchNextPage, isFetchingNextPage } = membersQuery;
  const [removing, setRemoving] = useState<Member | null>(null);
  const [blocking, setBlocking] = useState<Member | null>(null);
  const [assigning, setAssigning] = useState<Member | null>(null);
  const { data: me } = useMe();
  // #1079 review: nothing changes in a club that isn't active (archived, pending), and nobody acts on their own row
  const active = club.status === undefined || club.status === "ACTIVE";
  const canRemove = active && can(membership, "MEMBER_REMOVE");
  const canAssign = active && can(membership, "ROLE_MANAGE");
  // #1519 (U-299 A, CS-U1): the server says whom I can act on (strictly below me), so the page and the server agree
  const removable = (member: Member) => canRemove && !!member.canRemove && member.userId !== me?.id;   // never my own row
  const assignable = (member: Member) => canAssign && !!member.canChangeRoles;
  // The roles are read only for the wording of a row I can't act on: above me, or at my level
  const { data: roles } = useRoles(clubId, (canRemove || canAssign) && !membership?.owner);
  function withinMine(member: Member) {
    const held = new Set(membership?.permissions ?? []);
    const byId = new Map((roles ?? []).map((role) => [role.id, role]));
    return (member.roles ?? []).every((role) => (byId.get(role.id)?.permissions ?? []).every((p) => held.has(p)));
  }
  /** Why a manager sees no buttons on a row (R2C-1, CS-U1): someone who can do more, or as much. */
  const hint = (member: Member) => {
    if (!(canAssign || canRemove) || member.owner || member.userId === me?.id || membership?.owner || !roles) return null;
    const first = (member.displayName ?? member.login ?? "They").split(" ")[0];
    const noRoles = canAssign && !assignable(member);
    const noRemove = canRemove && !removable(member);
    if (!noRoles && !noRemove) return null;
    if (!withinMine(member)) return removable(member) || assignable(member) ? null : "Only an owner can change them";
    // CM2-2 with the split flags (#1519): the line names only what an owner has to do
    const what = noRoles && noRemove ? "change their roles or remove them" : noRoles ? "change their roles" : "remove them";
    return `${first} has the same powers as you, so only an owner can ${what}.`;
  };
  const members = data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const total = data?.pages[0]?.totalElements ?? 0;

  if (error instanceof ApiError && error.status === 403) {
    // LS-2: the way in, right where it's needed
    return <EmptyState icon={LockIcon} title="Members only" description="Join the club to see who is in it."
                       action={<JoinButton club={{ id: clubId, name: club.name ?? "", status: club.status ?? "", joinPolicy: club.joinPolicy ?? "", slug: club.slug, hidden: club.hidden }} />} />;
  }
  return (
    <>
      <PageHeader level={2} title="Members" headingId={headingId} description={data ? `${total} ${total === 1 ? "member" : "members"}${query.trim() ? " found" : ""}` : undefined} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="search" aria-label="Search members" placeholder="Name or login…" className="max-w-sm"
               value={text} onChange={(event) => setText(event.target.value)} />
        {!!clubRoles?.length && (
          // CM2-2 (#1079): "Role" beside the search; on phones a chip row
          <label className="hidden items-center gap-2 text-sm sm:flex">
            Role
            <select className="h-9 rounded-md border bg-background px-2" value={role?.name?.toLowerCase() ?? ""} onChange={(e) => chooseRole(e.target.value)}>
              <option value="">All roles</option>
              {clubRoles.map((r) => <option key={r.id} value={(r.name ?? "").toLowerCase()}>{r.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {!!clubRoles?.length && (
        <div role="group" aria-label="Role" className="mb-4 flex gap-2 overflow-x-auto sm:hidden">
          {[{ id: "", name: "All roles" }, ...clubRoles].map((r) => {
            const on = r.id ? role?.id === r.id : !role;
            return (
              <Button key={r.id || "all"} type="button" size="sm" variant={on ? "secondary" : "outline"} aria-pressed={on}
                      className={cn("shrink-0 rounded-full pointer-coarse:h-11")} onClick={() => chooseRole(r.id ? r.name ?? "" : "")}>
                {r.name}
              </Button>
            );
          })}
        </div>
      )}
      {isPending ? (
        <Skeleton className="h-40" aria-hidden="true" />
      ) : failedLoad(membersQuery, "the members") ?? (members.length === 0 && role && !query.trim() ? (
        <EmptyState title={`Nobody in ${isolate(club.name ?? "the club")} has the ${isolate(role.name)} role.`}
                    action={<Button variant="outline" size="sm" onClick={() => chooseRole("")}>Show all members</Button>} />
      ) : members.length === 0 ? (
        <NoResults query={text} onClear={() => setText("")}
                   wider={text.trim().length >= 2 ? { label: `Search everyone for “${text.trim()}”`, to: `/people/discover?q=${encodeURIComponent(text.trim())}` } : undefined} />
      ) : (
        <ul ref={list} aria-label="Members" className="divide-y rounded-xl border">
          {members.map((member) => (
            <li key={member.userId} data-row-key={member.userId} className="flex flex-wrap items-center gap-3 p-3">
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
              {hint(member) && <span className="text-xs text-muted-foreground">{hint(member)}</span>}
              {assignable(member) && (
                <Button variant="ghost" size="sm" aria-label={`Roles of ${isolate(member.displayName)}`} onClick={() => setAssigning(member)}>
                  Roles…
                </Button>
              )}
              {removable(member) && (
                <Button variant="ghost" size="sm" aria-label={`Remove ${isolate(member.displayName)}`} onClick={() => setRemoving(member)}>
                  Remove…
                </Button>
              )}
              {removable(member) && (
                // U-160 A (#1185): next to Remove; keeps them out until someone unblocks them
                <Button variant="ghost" size="sm" className="text-destructive" aria-label={`Remove and block ${isolate(member.displayName)}`} onClick={() => setBlocking(member)}>
                  Remove and block…
                </Button>
              )}
            </li>
          ))}
        </ul>
      ))}
      {hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="outline" aria-disabled={isFetchingNextPage || undefined} onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }}>
            {isFetchingNextPage ? "Loading…" : "More members"}
          </Button>
        </div>
      )}
      <RemoveMemberDialog clubId={clubId} clubName={club.name} member={removing} onClose={() => setRemoving(null)} onRemoved={() => removed(removing)} />
      <BlockMemberDialog clubId={clubId} clubName={club.name} member={blocking} onClose={() => setBlocking(null)} onRemoved={() => removed(blocking)} />
      {assigning && (
        <AssignRolesDialog clubId={clubId} member={assigning} held={new Set(membership?.permissions ?? [])}
                           onClose={() => setAssigning(null)} />
      )}
    </>
  );
}

function BlockMemberDialog({ clubId, clubName, member, onClose, onRemoved }: {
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
                   description={`They leave ${club} and can't join or ask to join again until someone unblocks them in Club settings › Blocked. What they posted stays.`}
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
function RemoveMemberDialog({ clubId, clubName, member, onClose, onRemoved }: {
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
function AssignRolesDialog({ clubId, member, held, onClose }: {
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
          <DialogTitle>Roles of <bdi>{member.displayName}</bdi></DialogTitle>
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
