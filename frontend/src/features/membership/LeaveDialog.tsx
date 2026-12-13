import { toast } from "sonner";
import { Link } from "@/shared/navigation";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { useLeaveClub, useLeavingCounts } from "./api";

type Named = { title: string };

/** "Sooner", "Sooner and Later", "Sooner, Later and 3 more": the first titles the server sends, then how many more. */
export function listed(first: Named[], count: number): string {
  const names = first.slice(0, 3).map((item) => item.title);
  const more = count - names.length;
  if (more > 0) return `${names.join(", ")} and ${more} more`;
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * #985 (JR-7): leaving says what goes and what stays, with live counts. Upcoming RSVPs are removed (the hosts see the
 * person isn't going), goal progress is removed and can't be brought back (until #986 keeps it for 30 days), and
 * messages, posts and DMs stay. An owner is pointed to Ownership, where a sole owner hands the club on first.
 */
export function LeaveDialog({ club, owner = false, open, onClose }: {
  club: { id: string; name: string; slug?: string; joinPolicy: string };
  owner?: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const leave = useLeaveClub(club.id);
  const { rsvps, goals } = useLeavingCounts(club.id, open);
  const comeBack = club.joinPolicy === "OPEN" ? "You can join again at any time." : "To come back you'll have to request to join again.";

  const lines = (() => {
    if (rsvps.isPending || goals.isPending) return <Skeleton className="h-10" aria-label="Checking what leaving removes" />;
    if (rsvps.isError || goals.isError) {
      return <li>Your upcoming RSVPs and your goal progress in {club.name} are removed.</li>;
    }
    const r = rsvps.data;
    const g = goals.data;
    return (
      <>
        {r.count === 1 && <li>Your RSVP to {listed(r.first, 1)} is removed (the host sees you're not going).</li>}
        {r.count > 1 && <li>Your {r.count} upcoming RSVPs are removed (the hosts see you're not going): {listed(r.first, r.count)}.</li>}
        {g.count === 1 && <li>Your progress on {listed(g.first, 1)} is removed and can't be brought back.</li>}
        {g.count > 1 && <li>Your progress on {g.count} goals is removed and can't be brought back: {listed(g.first, g.count)}.</li>}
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
                   onConfirm={() => leave.mutateAsync(undefined).then(() => { toast.success(`You left ${club.name}.`); })}>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {lines}
        <li>You keep your messages, posts and direct messages.</li>
      </ul>
    </ConfirmDialog>
  );
}
