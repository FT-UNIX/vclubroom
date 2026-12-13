import { BanIcon, LockIcon } from "lucide-react";
import { toast } from "sonner";
import { formatRelative } from "@/shared/lib/dates";
import { useOutletContext } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { type BlockedMember, useBlockedMembers, useMyMembership, useUnblockMember } from "./api";
import { can } from "./can";

/**
 * Club settings › Blocked (MEMBER_REMOVE, #1185, U-160 A): who was removed and blocked, newest first, with Unblock.
 * Always titled "Blocked from {club}", so it never reads like Settings › Privacy › Blocked people.
 */
export function BlockedMembersPage() {
  const club = useOutletContext<{ id?: string; name?: string }>();
  const clubId = club.id ?? "";
  const { data: membership } = useMyMembership(clubId);
  const allowed = can(membership, "MEMBER_REMOVE");
  const { data: blocked } = useBlockedMembers(clubId, allowed);
  const unblock = useUnblockMember(clubId);

  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    return <EmptyState icon={LockIcon} title="Only people who remove members see this" description="Ask an owner for a role with the Remove members permission." />;
  }
  if (!blocked) return <FullPageSpinner />;

  const onUnblock = (person: BlockedMember) => unblock.mutate(person.userId ?? "", {
    onSuccess: () => toast.success(`${person.displayName} can join again.`),
    onError: (error) => toast.error(error.message || "Couldn't unblock. Try again."),
  });

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Blocked from {club.name ?? "this club"}</h2>
        <p className="text-sm text-muted-foreground">They can't join or ask to join. Unblocking lets them join again like anyone else.</p>
      </div>
      {blocked.length === 0
        ? <EmptyState icon={BanIcon} title="Nobody is blocked" description="People you remove and block show up here." />
        : (
          <ul aria-label={`Blocked from ${club.name ?? "this club"}`} className="divide-y rounded-xl border">
            {blocked.map((person) => (
              <li key={person.userId} className="flex flex-wrap items-center gap-3 p-3">
                <ClubAvatar name={person.displayName ?? ""} url={person.avatarUrl} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm"><span className="font-medium">{person.displayName}</span> <span className="text-muted-foreground">@{person.login}</span></p>
                  {person.blockedAt && <p className="text-xs text-muted-foreground">Blocked {formatRelative(person.blockedAt)}</p>}
                </div>
                <Button variant="outline" size="sm" aria-label={`Unblock ${person.displayName}`}
                        disabled={unblock.isPending && unblock.variables === person.userId} onClick={() => onUnblock(person)}>
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
