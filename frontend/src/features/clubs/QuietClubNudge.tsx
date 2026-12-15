import { useState } from "react";
import { useHydrated } from "@/shared/lib/useHydrated";
import { Link } from "@/shared/navigation";
import { usePublicClub } from "@/features/discovery";
import { preloadEventDialog } from "@/features/calendar";
import { Button, buttonVariants } from "@/shared/ui/button";
import { readPerson, writePerson } from "@/shared/lib/personStorage";
import { isolate } from "@/shared/lib/bidi";

const QUIET_DAYS = 21;
/** Younger clubs get CM2-8's Set up card instead. */
const NEW_CLUB_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
// #1188: the person's own (clubroom:u:<id>:quiet-nudge.<club>), so it goes with them on a shared computer
const key = (clubId: string) => `quiet-nudge.${clubId}`;

/** Whether "Not now" still hides the card for this club (21 days). Kept in this browser until tips move to the server (QS-6). */
function snoozed(clubId: string, now: number): boolean {
  return Number(readPerson("local", key(clubId)) ?? 0) > now;
}

/** How long a club has been quiet, in words: "3 weeks", "2 months". */
export function quietFor(days: number): string {
  if (days >= 60) return `${Math.floor(days / 30)} months`;
  const weeks = Math.floor(days / 7);
  return `${weeks} weeks`;
}

/**
 * QS-3 (#1181): on club Home, an owner whose club had no activity for 21 days is nudged once in a while: "Robot Lab has
 * been quiet for 3 weeks." with Plan an event, Write a post and Not now (hidden 21 days). Club Home only, never a
 * notice, and never for a club under 30 days old (CM2-8's Set up card). Last activity is the club's own value, which
 * #1180 makes count chat messages, events, answers and goal ticks as well as forum posts.
 */
export function QuietClubNudge({ clubId, slug, name, writeTo, onPlan, planBusy = false, now = Date.now() }: {
  clubId: string; slug: string; name: string;
  /** Where Write a post goes: the club's first forum channel, if there is one. */
  writeTo?: string;
  /** Opens the new event form; absent when this owner can't schedule events. */
  onPlan?: () => void;
  /** LD-1 (PT-30): the event form is still loading after Plan an event. */
  planBusy?: boolean;
  now?: number;
}) {
  const { data: profile } = usePublicClub(slug);
  // HY-1 (#1380): the snooze is in this browser's storage, which the server can't read: hidden until React has the page,
  // then read, so the server's HTML and the first render agree
  const hydrated = useHydrated();
  const [dismissed, setDismissed] = useState(false);
  const hidden = dismissed || !hydrated || snoozed(clubId, now);
  const last = profile?.lastActivityAt ? Date.parse(profile.lastActivityAt) : NaN;
  const days = Math.floor((now - last) / DAY);
  const founded = profile?.foundedAt ? Date.parse(profile.foundedAt) : NaN;
  const young = Number.isFinite(founded) && now - founded < NEW_CLUB_DAYS * DAY;
  if (hidden || young || !Number.isFinite(days) || days < QUIET_DAYS) return null;

  function notNow() {
    writePerson("local", key(clubId), String(now + QUIET_DAYS * DAY));   // private mode: hidden for this visit
    setDismissed(true);
  }

  return (
    <section aria-label="A quiet club" className="space-y-3 rounded-xl border bg-card p-4">
      <p className="font-semibold">{isolate(name)} has been quiet for {quietFor(days)}.</p>
      <div className="flex flex-wrap gap-2">
        {onPlan && <Button size="sm" busy={planBusy} onPointerEnter={preloadEventDialog} onFocus={preloadEventDialog} onClick={onPlan}>Plan an event</Button>}
        {writeTo && <Link to={writeTo} className={buttonVariants({ variant: "outline", size: "sm" })}>Write a post</Link>}
        <Button size="sm" variant="ghost" onClick={notNow}>Not now</Button>
      </div>
    </section>
  );
}
