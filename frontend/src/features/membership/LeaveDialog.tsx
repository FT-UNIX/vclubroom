import { toast } from "sonner";
import { Link } from "@/shared/navigation";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { useLeaveClub, useLeavingCounts, useMyMembership } from "./api";

type Named = { title: string };

/** "Sooner", "Sooner and Later", "Sooner, Later and 3 more": the first titles the server sends, then how many more. */
export function listed(first: Named[], count: number): string {
  const names = first.slice(0, 3).map((item) => item.title);
  const more = count - names.length;
  if (more > 0) return `${names.join(", ")} and ${more} more`;
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * #985 (JR-7, LC-1, LC-2, U-125 A): leaving says what goes and what stays, with live counts. Upcoming RSVPs are
 * removed (the hosts see the person isn't going), goal progress is kept for 30 days (#986), roles end, and messages,
 * posts and DMs stay. An owner is pointed to Ownership, where a sole owner hands the club on first. Leaving waits
 * 10 s behind "You left {club}." with Undo.
 */
export function LeaveDialog({ club, owner = false, open, onClose }: {
  club: { id: string; name: string; slug?: string; joinPolicy: string };
  owner?: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const leave = useLeaveClub(club.id);
  const { rsvps, goals } = useLeavingCounts(club.id, open);
  const { data: membership } = useMyMembership(club.id);
  const comeBack = club.joinPolicy === "OPEN" ? "You can join again at any time." : "To come back, you'll need to ask to join again.";
  // LC-1: the roles that end with membership (Member is everyone's; Owner is handled through Ownership)
  const roles = (membership?.roles ?? []).filter((role) => !role.system).map((role) => role.name ?? "");

  const lines = (() => {
    if (rsvps.isPending || goals.isPending) return <Skeleton className="h-10" aria-label="Checking what leaving removes" />;
    if (rsvps.isError || goals.isError) return <li>Your upcoming RSVPs are removed. Goal progress is kept for 30 days.</li>;
    const r = rsvps.data;
    const g = goals.data;
    return (
      <>
        {r.count === 1 && <li>Your RSVP to {listed(r.first, 1)} is removed (the host sees you're not going).</li>}
        {r.count > 1 && <li>Your {r.count} upcoming RSVPs are removed (the hosts see you're not going): {listed(r.first, r.count)}.</li>}
        {g.count === 1 && <li>Your progress on {listed(g.first, 1)} is kept for 30 days in case you come back. Badges you earned stay.</li>}
        {g.count > 1 && <li>Your progress on {g.count} goals is kept for 30 days in case you come back. Badges you earned stay.</li>}
      </>
    );
  })();

  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Leave ${club.name}?`}
                   description={owner ? (
                     <>You own {club.name}. If you're its only owner, hand it to someone or step down in{" "}
                       {club.slug ? <Link to={`/c/${club.slug}/settings/ownership`} className="text-link underline">Ownership</Link> : "Ownership"} first.</>
                   ) : comeBack}
                   confirmLabel="Leave club" busyLabel="Leaving…"
                   // e.g. LAST_OWNER: "Invite a co-owner first." shows in the dialog
                   onConfirm={() => { leaveWithUndo(club.id, club.name, () => leave.mutateAsync(undefined)); return Promise.resolve(); }}>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {lines}
        {roles.length > 0 && <li>Your {listed(roles.map((title) => ({ title })), roles.length)} {roles.length === 1 ? "role ends" : "roles end"}.</li>}
        <li>You keep your messages and posts. Direct messages with members stay.</li>
        {owner && <li>{comeBack}</li>}
      </ul>
    </ConfirmDialog>
  );
}

/**
 * LC-2: "You left {club}." with Undo for 10 s; the leave is sent when the toast goes, or at once if the page closes.
 * Kept outside the dialog, which is gone as soon as it closes.
 */
const waiting = new Map<string, () => void>();
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { for (const send of [...waiting.values()]) send(); });

export const LEAVE_UNDO_MS = 10_000;
export function leaveWithUndo(clubId: string, name: string, send: () => Promise<unknown>) {
  let settled = false;
  const commit = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    waiting.delete(clubId);
    send().catch(() => toast.error(`Couldn't leave ${name}. Try again.`));
  };
  const timer = setTimeout(commit, LEAVE_UNDO_MS);
  waiting.set(clubId, commit);
  toast.success(`You left ${name}.`, {
    duration: LEAVE_UNDO_MS,
    action: { label: "Undo", onClick: () => { settled = true; clearTimeout(timer); waiting.delete(clubId); } },
  });
}
