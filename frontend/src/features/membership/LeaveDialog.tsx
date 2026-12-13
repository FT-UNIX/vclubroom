import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { formatDate } from "@/shared/lib/dates";
import { holdSend } from "@/shared/lib/heldSends";
import { Link, useLocation, useNavigate } from "@/shared/navigation";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { useMe } from "@/features/auth";
import { useLeaveClub, useLeavingCounts, useMemberSummary } from "./api";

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
 * posts and DMs stay, and events I host pass to an owner (LD-1). An owner is pointed to Ownership, where a sole owner
 * hands the club on first. Leaving lands on the club's home, or Clubs for a hidden club (#1288, F392-2), and waits
 * 10 s behind "You left {club}." with Undo.
 */
export function LeaveDialog({ club, owner = false, roles: myRoles = [], open, onClose }: {
  club: { id: string; name: string; slug?: string; joinPolicy: string; hidden?: boolean; status?: string };
  owner?: boolean;
  /** My roles in the club, from the membership the caller already has (a second query here refetched it on mount). */
  roles?: { name?: string; system?: boolean }[];
  open: boolean;
  onClose: () => void;
}) {
  const leave = useLeaveClub(club.id);
  const { rsvps, goals } = useLeavingCounts(club.id, open);
  const { data: me } = useMe();
  const { data: summary } = useMemberSummary(club.id, owner && open);
  const ownership = club.slug ? `/c/${club.slug}/settings/ownership` : null;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const home = club.hidden ? "/clubs" : club.slug ? `/c/${club.slug}` : null;
  const comeBack = club.status === "ARCHIVED" ? "It's archived, so you can't join again unless it's revived."    // F392-3 (#1206)
    : club.joinPolicy === "OPEN" ? "You can join again at any time." : "To come back, you'll need to ask to join again.";
  // LC-1: the roles that end with membership (Member is everyone's; Owner is handled through Ownership)
  const roles = myRoles.filter((role) => !role.system).map((role) => role.name ?? "");

  const lines = (() => {
    if (rsvps.isPending || goals.isPending) return <Skeleton className="h-10" aria-label="Checking what leaving removes" />;
    if (rsvps.isError || goals.isError) {
      return <li>Your upcoming RSVPs are removed. Goal progress is kept for 30 days. Events you host pass to an owner.</li>;   // LD-5
    }
    const r = rsvps.data;
    const g = goals.data;
    // LD-1 (H462-1): events I host have their own line, so they're out of the RSVP line and its count
    const hostedAnswered = r.first.filter((item) => item.hosting).length;
    const answered = r.first.filter((item) => !item.hosting);
    const answeredCount = Math.max(0, r.count - hostedAnswered);
    const hosted = r.hosted ?? [];
    const hostedCount = r.hostedCount ?? hosted.length;
    const firstHosted = hosted[0];
    return (
      <>
        {firstHosted && hostedCount === 1 && <li>You host {firstHosted.title} ({formatDate(firstHosted.startsAt)}). It passes to one of the club's owners.</li>}
        {firstHosted && hostedCount > 1 && (
          <li>You host {firstHosted.title} ({formatDate(firstHosted.startsAt)}) and {hostedCount - 1} more {hostedCount === 2 ? "event" : "events"}. They pass to one of the club's owners.</li>
        )}
        {answeredCount === 1 && <li>Your RSVP to {listed(answered, 1)} is removed (the host sees you're not going).</li>}
        {answeredCount > 1 && <li>Your {answeredCount} upcoming RSVPs are removed (the hosts see you're not going): {listed(answered, answeredCount)}.</li>}
        {g.count === 1 && <li>Your progress on {listed(g.first, 1)} is kept for 30 days in case you come back. Badges you earned stay.</li>}
        {g.count > 1 && <li>Your progress on {g.count} goals is kept for 30 days in case you come back. Badges you earned stay.</li>}
      </>
    );
  })();

  // R2C-13 (#1079): the last owner can't leave; the dialog says why up front and leads to Ownership, with no Leave
  if (owner && summary?.owners?.length === 1) {
    return (
      <ConfirmDialog open={open} onClose={onClose} tone="default" title={`You're the only owner of ${club.name}`}
                     description="A club always has an owner. Invite a co-owner in Settings › Ownership, then you can leave."
                     confirmLabel="Go to Ownership" cancelLabel="Stay"
                     onConfirm={() => { if (ownership) navigate(ownership); return Promise.resolve(); }} />
    );
  }
  // R2C-12, F1079-3: an owner leaving stops being an owner (stepping down keeps them a member); the owner who stays, named
  const others = (summary?.owners ?? []).filter((person) => person.id !== me?.id);
  const other = others[0];
  // F424-1: "Carol Silva stays as owner.", "Carol Silva and 1 other stay as owners.", "… and 2 others …"
  const more = others.length - 1;
  const staying = other && `${other.displayName || other.login || "another owner"}${more > 0 ? ` and ${more} ${more === 1 ? "other" : "others"} stay as owners` : " stays as owner"}`;
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Leave ${club.name}?`}
                   description={owner && other ? (
                     <>You'll stop being an owner; {staying}. To stay a
                       member, step down in{" "}
                       {ownership ? <Link to={ownership} className="text-link underline">Settings › Ownership</Link> : "Settings › Ownership"} instead.</>
                   ) : owner ? (
                     <>You own {club.name}. If you're its only owner, invite a co-owner or transfer ownership in{" "}
                       {club.slug ? <Link to={`/c/${club.slug}/settings/ownership`} className="text-link underline">Settings › Ownership</Link> : "Settings › Ownership"} first.</>
                   ) : comeBack}
                   tone="danger" cancelLabel="Stay" confirmLabel="Leave club" busyLabel="Leaving…"      // LD-4
                   onConfirm={() => {
                     // #1288: a channel, settings or members page is for members; the club's home is for everyone
                     if (home && pathname !== home) navigate(home, { replace: true });
                     // errors: leaveWithUndo says them, with Try again (LD-3)
                     arriveThenSay(() => leaveWithUndo(club.name, () => leave.mutateAsync(undefined)));
                     return Promise.resolve();
                   }}>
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
 * LC-2: "You left {club}." with Undo for 10 s. Kept outside the dialog (the toast lives in the app's region, like
 * Leave goal), so moving to another page inside the app doesn't lose it. MX-2: it's sent when the toast goes, or at once
 * when the tab closes (pagehide, through the API client's keepalive), and dropped unsent only when the session changes
 * in another tab (#1398's heldSends).
 */
const waiting = new Set<() => void>();
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { for (const send of [...waiting]) send(); });

export const LEAVE_UNDO_MS = 10_000;
export function leaveWithUndo(name: string, send: () => Promise<unknown>) {
  let settled = false;
  let release = () => {};
  const settle = () => {
    if (settled) return false;
    settled = true;
    clearTimeout(timer);
    waiting.delete(commit);
    release();
    return true;
  };
  const attempt = () => {
    send().catch((error: unknown) => {
      // LD-3: with Try again, except where trying again can't help. TO REVIEW: LAST_OWNER's words, and the swap to
      // failureText now that #440 is on main.
      const known: Record<string, string> = {
        LAST_OWNER: `Couldn't leave ${name}. You're its only owner: invite a co-owner or transfer ownership in Settings › Ownership first.`,
      };
      const own = error instanceof ApiError && error.code ? known[error.code] : undefined;
      if (own) toast.error(own);
      else toast.error(`Couldn't leave ${name}.`, { action: { label: "Try again", onClick: attempt } });
    });
  };
  const commit = () => { if (settle()) attempt(); };
  const timer = setTimeout(commit, LEAVE_UNDO_MS);
  waiting.add(commit);
  const shown = toast.success(`You left ${name}.`, {
    duration: LEAVE_UNDO_MS,
    action: { label: "Undo", onClick: () => { settle(); } },
  });
  // (sonner always has dismiss; the test mocks of toast may not)
  release = holdSend(() => { settle(); if (typeof toast.dismiss === "function") toast.dismiss(shown); });
}
