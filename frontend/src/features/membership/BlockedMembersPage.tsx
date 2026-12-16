import { BanIcon, LockIcon } from "lucide-react";
import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { useOutletContext } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ErrorState } from "@/shared/ui/ErrorState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { useUndoable } from "@/shared/ui/useUndoable";
import { type BlockedMember, useBlockedMembers, useMyMembership, useUnblockMember } from "./api";
import { can } from "./can";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { isolate, personName } from "@/shared/lib/bidi";

/** "Carol" from Carol Silva. */
const firstName = (name: string) => name.split(" ")[0];

/**
 * Club settings › Blocked (MEMBER_REMOVE, #1185, U-160 A): who was removed and blocked, newest first, with Unblock.
 * Always titled "Blocked from {club}", so it never reads like Settings › Privacy › Blocked people.
 */
export function BlockedMembersPage() {
  const club = useOutletContext<{ id?: string; name?: string }>();
  const clubId = club.id ?? "";
  const membershipQuery = useMyMembership(clubId);
  const membership = membershipQuery.data;
  const allowed = can(membership, "MEMBER_REMOVE");
  const blockedQuery = useBlockedMembers(clubId, allowed);
  const blocked = blockedQuery.data;
  const unblock = useUnblockMember(clubId);
  const undo = useUndoable();

  // WQ-1: a failed load says so, never a spinner forever
  const failed = (membershipQuery.isError && !membership) || (blockedQuery.isError && !blocked);
  if (failed) {
    const retry = () => { if (membershipQuery.isError) void membershipQuery.refetch(); if (blockedQuery.isError) void blockedQuery.refetch(); };
    return <ErrorState what="blocked people" onRetry={retry} retrying={membershipQuery.isRefetching || blockedQuery.isRefetching} />;
  }
  if (!membership) return <FullPageSpinner />;
  if (!allowed) {
    // F368-4 (NX-3): club settings pages someone can't use read as not available, like every other
    return <NotFoundState pageTitle="Page isn't available" icon={LockIcon} title="This page isn't available." />;
  }
  if (!blocked) return <FullPageSpinner />;

  // WQ-2 (PT-1): Undo for 10 s, since blocking again needs the member menu, which they're no longer in
  const onUnblock = (person: BlockedMember) => undo.run(person.userId ?? "", {
    action: `unblock ${isolate(person.displayName)}`,
    message: `${personName(person)} can join again.`,
    commit: () => unblock.mutateAsync(person.userId ?? ""),
    // CB-3: a page from before the blocker outranked me; the list reloads either way (useUnblockMember)
    known: person.blockedBy?.name ? {
      BLOCK_OUTRANKED: `${isolate(person.blockedBy.name)} blocked them, so only ${isolate(firstName(person.blockedBy.name))} or someone with a higher role can unblock them.`,
    } : undefined,
  });
  const shown = blocked.filter((person) => !undo.isHidden(person.userId ?? ""));

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Blocked from {club.name ? isolate(club.name) : "this club"}</h2>
        <p className="text-sm text-muted-foreground">They can't join or ask to join. Unblocking lets them join again like anyone else.</p>
      </div>
      {shown.length === 0
        ? <EmptyState icon={BanIcon} title="Nobody is blocked" description="People you remove and block show up here." />
        : (
          <ul aria-label={`Blocked from ${isolate(club.name ?? "this club")}`} className="divide-y rounded-xl border">
            {shown.map((person) => (
              <li key={person.userId} className="flex flex-wrap items-center gap-3 p-3">
                <ClubAvatar name={person.displayName ?? ""} url={person.avatarUrl} size="sm" />
                <div className="min-w-0 flex-1">
                  {/* PH-4: the name alone on line one; @login and when on line two */}
                  <p className="line-clamp-2 break-words text-sm font-medium">{person.displayName}</p>
                  {/* CB-3: by whom, with their role; once the blocker left the club, just when */}
                  <p className="text-xs text-muted-foreground">
                    @{person.login}{person.blockedAt && <> · Blocked <time suppressHydrationWarning dateTime={person.blockedAt} title={formatDateTime(person.blockedAt)}>{formatRelative(person.blockedAt)}</time></>}
                    {person.blockedBy?.name && <> by <bdi translate="no">{person.blockedBy.name}</bdi>{person.blockedBy.role && ` (${person.blockedBy.role})`}</>}
                  </p>
                  {person.reason && <p className="text-xs break-words text-muted-foreground">Reason: <span dir="auto">{person.reason}</span></p>}
                  {person.canUnblock === false && person.blockedBy?.name && (
                    <p className="text-xs text-muted-foreground">{isolate(firstName(person.blockedBy.name))} or someone with a higher role can unblock them.</p>
                  )}
                </div>
                {person.canUnblock !== false && (
                  <Button variant="outline" size="sm" aria-label={`Unblock ${isolate(person.displayName)}`} className="pointer-coarse:min-h-11"
                          onClick={() => onUnblock(person)}>
                    Unblock
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
