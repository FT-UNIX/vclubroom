import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";
import { arriveThenSay } from "@/shared/lib/arriveThenSay";
import { formatDate } from "@/shared/lib/dates";
import { holdSend } from "@/shared/lib/heldSends";
import { useLocation, useNavigate } from "@/shared/navigation";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { useLeaveClub, useLeavingCounts, useMemberSummary } from "./api";
import { isolate, personName } from "@/shared/lib/bidi";
import { useMe } from "@/features/auth";

/** LC-3 (F424-1, #1079): who stays in charge when a co-owner leaves. */
export function staysAsOwner(others: { displayName?: string | null; login?: string | null }[]): string {
  const first = personName(others[0]);
  const more = others.length - 1;
  return more === 0 ? `${first} stays as owner.` : `${first} and ${more} ${more === 1 ? "other" : "others"} stay as owners.`;
}

type Named = { title: string };

/** "Sooner", "Sooner and Later", "Sooner, Later and 3 more": the first titles the server sends, then how many more. */
export function listed(first: Named[], count: number): string {
  const names = first.slice(0, 3).map((item) => item.title);
  const more = count - names.length;
  if (more > 0) return `${names.map(isolate).join(", ")} and ${more} more`;
  return names.length <= 1 ? names.map(isolate).join("") : `${names.slice(0, -1).map(isolate).join(", ")} and ${isolate(names.at(-1) ?? "")}`;
}

/**
 * #985 (JR-7, LC-1, LC-2, U-125 A): leaving says what goes and what stays, with live counts. Upcoming RSVPs are
 * removed (the hosts see the person isn't going), goal progress is removed (LM-1, #1549: until #986's soft leave ships,
 * leaving deletes it; badges stay), roles end, and messages,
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
  const { data: me } = useMe();
  const ownersQuery = useMemberSummary(owner && open ? club.id : "");
  const { data: summary } = ownersQuery;
  const coOwners = (summary?.owners ?? []).filter((o) => o.id !== me?.id);
  // LV-1 (#1856, JR-7): the only owner can't leave (the server refuses LAST_OWNER), so they're never offered Leave
  const onlyOwner = owner && !!summary && coOwners.length === 0;
  // 1856-1, 1856-2: until an owner's co-owners are known, a neutral dialog with Stay only (never "the only owner" to a
  // co-owner, never Leave on a guess); if they can't be read, it says so with Try again
  const { rsvps, goals } = useLeavingCounts(club.id, open);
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
      // LD-5, LM-1: only what's true; #1838: goal progress goes too, counted or not
      return <li>Your upcoming RSVPs and goal progress are removed. Your messages, posts and badges stay.</li>;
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
        {firstHosted && hostedCount === 1 && <li>You host <bdi translate="no">{firstHosted.title}</bdi> ({formatDate(firstHosted.startsAt)}). It passes to one of the club's owners.</li>}
        {firstHosted && hostedCount > 1 && (
          <li>You host <bdi translate="no">{firstHosted.title}</bdi> ({formatDate(firstHosted.startsAt)}) and {hostedCount - 1} more {hostedCount === 2 ? "event" : "events"}. They pass to one of the club's owners.</li>
        )}
        {answeredCount === 1 && <li>Your RSVP to {listed(answered, 1)} is removed (the host sees you're not going).</li>}
        {answeredCount > 1 && <li>Your {answeredCount} upcoming RSVPs are removed (the hosts see you're not going): {listed(answered, answeredCount)}.</li>}
        {/* LM-1 (#1549): leaving deletes goal progress today; "kept for 30 days" returns with #986's soft leave */}
        {g.count === 1 && <li>Your progress on {listed(g.first, 1)} is removed. Badges you earned stay.</li>}
        {g.count > 1 && <li>Your progress on {g.count} goals is removed. Badges you earned stay.</li>}
      </>
    );
  })();

  // #1856 (design): one dialog, kept open, whose content follows what's known: an owner's waits for the club's owners
  // (neutral, Stay only), says when they can't be read (Try again), then becomes the only owner's or the usual one.
  // Swapping dialogs would remount it, and its Back entry with it
  const state = !owner || summary ? (onlyOwner ? "only" : "leave") : ownersQuery.isError ? "failed" : "checking";
  const ownership = club.slug ? `/c/${club.slug}/settings/ownership` : null;
  const alone = (summary?.memberCount ?? 0) <= 1;
  const clubBdi = <bdi translate="no">{club.name}</bdi>;                // isolated (rtlNames), never translated
  return (
    <ConfirmDialog open={open} onClose={onClose} cancelLabel="Stay"
                   action={state === "only" ? "go to Ownership" : "leave the club"}
                   title={state === "only" ? <>You're the only owner of {clubBdi}</> : <>Leave {clubBdi}?</>}
                   description={state === "checking" ? <span className="sr-only">Checking the club's owners.</span>
                     : state === "failed" ? <span role="alert">Couldn't check {clubBdi}'s owners.</span>
                     : state === "only" ? (alone ? <>Nobody else is in {clubBdi} yet. Invite someone as owner in Settings › Ownership, then you can leave.</>
                       : "A club always has an owner. Invite a co-owner in Settings › Ownership, then you can leave.")
                     : owner ? `You'll stop being an owner. ${staysAsOwner(coOwners)}` : comeBack}
                   noConfirm={state === "checking" || state === "failed"}
                   actions={state === "failed" && <Button variant="outline" busy={ownersQuery.isFetching} onClick={() => void ownersQuery.refetch()}>Try again</Button>}
                   tone={state === "only" ? "default" : "danger"}
                   confirmLabel={state === "only" ? "Go to Ownership" : "Leave club"} busyLabel={state === "only" ? undefined : "Leaving…"}   // LD-4
                   onConfirm={() => {
                     if (state === "only") { if (ownership) navigate(ownership); return Promise.resolve(); }
                     // #1288: a channel, settings or members page is for members; the club's home is for everyone
                     if (home && pathname !== home) navigate(home, { replace: true });
                     // errors: leaveWithUndo says them, with Try again (LD-3)
                     arriveThenSay(() => leaveWithUndo(club.name, () => leave.mutateAsync(undefined)));
                     return Promise.resolve();
                   }}>
      {state === "checking" && <Skeleton aria-hidden="true" className="h-10" />}
      {state === "leave" && (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {lines}
          {roles.length > 0 && <li>Your {listed(roles.map((title) => ({ title })), roles.length)} {roles.length === 1 ? "role ends" : "roles end"}.</li>}
          <li>You keep your messages and posts. Direct messages with members stay.</li>
          {owner && <li>{comeBack}</li>}
        </ul>
      )}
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
      // LV-1 (#1856): a refused leave never leaves "You left" standing; the error takes its place
      if (typeof toast.dismiss === "function") toast.dismiss(shown);
      // LD-3, through toastError (#452): Try again where it may help; LAST_OWNER says where to go instead
      toastError(error, `leave ${isolate(name)}`, { retry: attempt, known: {
        LAST_OWNER: `Couldn't leave ${isolate(name)}. You're its only owner: invite a co-owner or transfer ownership in Settings › Ownership first.`,
      } });
    });
  };
  const commit = () => { if (settle()) attempt(); };
  const timer = setTimeout(commit, LEAVE_UNDO_MS);
  waiting.add(commit);
  const shown = toast.success(`You left ${isolate(name)}.`, {
    duration: LEAVE_UNDO_MS,
    action: { label: "Undo", onClick: () => { settle(); } },
  });
  // (sonner always has dismiss; the test mocks of toast may not)
  release = holdSend(() => { settle(); if (typeof toast.dismiss === "function") toast.dismiss(shown); });
}
