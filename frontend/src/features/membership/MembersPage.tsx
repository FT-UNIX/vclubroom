import { LockIcon } from "lucide-react";
import { NoResults } from "@/shared/ui/NoResults";
import { useId, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "@/shared/navigation";
import { focusAfterRowRemoval } from "@/shared/lib/focusAfterRowRemoval";
import { cn } from "@/shared/lib/utils";
import { ApiError } from "@/shared/api/errors";
import { formatDate } from "@/shared/lib/dates";
import { useDebounce } from "@/shared/lib/useDebounce";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Member, useMembers, useMyMembership, useRoles } from "./api";
import { can } from "./can";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { failedLoad } from "@/shared/ui/failedLoad";
import { JoinButton } from "./JoinButton";
import { useMe } from "@/features/auth";
import { isolate } from "@/shared/lib/bidi";
import { lazyDialog } from "@/shared/ui/lazyDialog";

/**
 * /c/:slug/members (E07-S04): who is in the club, owners first, searchable. Holders of MEMBER_REMOVE remove members,
 * never owners (BR-05); holders of ROLE_MANAGE give out the club's custom roles (E13-S02). The club comes from the
 * outlet context (see JoinRequestsPage).
 */

// The size budget (#1556): removing, blocking and roles load when one is first opened; a dialog that doesn't load says
// so in a toast and closes (lazyDialog)
const Remove = lazyDialog(() => import("./MemberDialogs").then((m) => m.RemoveMemberDialog));
const Block = lazyDialog(() => import("./MemberDialogs").then((m) => m.BlockMemberDialog));
const Assign = lazyDialog(() => import("./MemberDialogs").then((m) => m.AssignRolesDialog));
/** HR-2: a trigger warms its dialog when pointed at or focused. */
const warm = (dialog: { preload: () => Promise<unknown> }) => ({
  onPointerEnter: () => void dialog.preload().catch(() => undefined),
  onFocus: () => void dialog.preload().catch(() => undefined),
});

export function MembersPage() {
  const club = useOutletContext<{ id?: string; name?: string; status?: string; joinPolicy?: string; slug?: string; hidden?: boolean }>();
  const clubId = club.id ?? "";
  // CM2-2 (#1079): the Role filter, by the role's name in the address (/members?role=moderator, from a settings row)
  const [params, setParams] = useSearchParams();
  // AP2-20 (#1125): a report's author link opens the list searched for them (/members?q=login)
  const [text, setText] = useState(() => params.get("q") ?? "");
  const query = useDebounce(text, 300);
  const { data: membership } = useMyMembership(clubId);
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
  // HR-2 (PT-30): the row's button shows busy while its dialog's code is still coming
  const removeLoading = Remove.useLoading(removing !== null);
  const blockLoading = Block.useLoading(blocking !== null);
  const assignLoading = Assign.useLoading(assigning !== null);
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
    const first = isolate((member.displayName ?? member.login ?? "They").split(" ")[0]);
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
        // #1728 (CLS): rows of a member row's own height (avatar, name, the Joined line), so the list arriving moves nothing
        <ul aria-hidden="true" className="divide-y rounded-xl border">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3 p-3">
              <Skeleton className="size-6 shrink-0 rounded-full" />
              <div className="flex-1">
                <Skeleton className="my-0.5 h-4 w-40 max-w-full" />{/* the name's 20 px line */}
                <Skeleton className="my-0.5 h-3 w-28 max-w-full" />{/* the Joined line's 16 px */}
              </div>
            </li>
          ))}
        </ul>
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
              {/* LT-8 (PT-8b, #1722): at large text the name takes the row's width; role menu and actions go under it */}
              <div className="min-w-0 flex-1 max-lg:large-text:basis-[calc(100%-40px-0.75rem)]">
                {/* LY-9 (#1684): the whole line wraps, name and login, never cut */}
                <p className="text-sm break-words">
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
                <Button variant="ghost" size="sm" aria-label={`Roles of ${isolate(member.displayName)}`} {...warm(Assign)}
                        busy={assignLoading && assigning?.userId === member.userId} onClick={() => setAssigning(member)}>
                  Roles…
                </Button>
              )}
              {removable(member) && (
                <Button variant="ghost" size="sm" aria-label={`Remove ${isolate(member.displayName)}`} {...warm(Remove)}
                        busy={removeLoading && removing?.userId === member.userId} onClick={() => setRemoving(member)}>
                  Remove…
                </Button>
              )}
              {removable(member) && (
                // U-160 A (#1185): next to Remove; keeps them out until someone unblocks them
                <Button variant="ghost" size="sm" className="text-destructive" aria-label={`Remove and block ${isolate(member.displayName)}`} {...warm(Block)}
                        busy={blockLoading && blocking?.userId === member.userId} onClick={() => setBlocking(member)}>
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
      <Remove.Dialog open={removing !== null} clubId={clubId} clubName={club.name} member={removing} onClose={() => setRemoving(null)} onRemoved={() => removed(removing)} />
      <Block.Dialog open={blocking !== null} clubId={clubId} clubName={club.name} member={blocking} onClose={() => setBlocking(null)} onRemoved={() => removed(blocking)} />
      {assigning && (
        <Assign.Dialog open clubId={clubId} member={assigning} held={new Set(membership?.permissions ?? [])}
                       onClose={() => setAssigning(null)} />
      )}
    </>
  );
}
