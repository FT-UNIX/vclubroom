import { useState } from "react";
import { Link } from "@/shared/navigation";
import { usePublicClub } from "@/features/discovery";
import { Button, buttonVariants } from "@/shared/ui/button";

const QUIET_DAYS = 21;
const DAY = 24 * 60 * 60 * 1000;
const key = (clubId: string) => `clubroom.quietNudge.${clubId}`;

/** Whether "Not now" still hides the card for this club (21 days). Kept in this browser until tips move to the server (QS-6). */
function snoozed(clubId: string, now: number): boolean {
  try {
    return Number(localStorage.getItem(key(clubId)) ?? 0) > now;
  } catch {
    return false;
  }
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
 * notice. Last activity is the club's own value (today: forum posts; #1180 adds chat, events, answers and goal ticks).
 */
export function QuietClubNudge({ clubId, slug, name, writeTo, onPlan, now = Date.now() }: {
  clubId: string; slug: string; name: string;
  /** Where Write a post goes: the club's first forum channel, if there is one. */
  writeTo?: string;
  /** Opens the new event form; absent when this owner can't schedule events. */
  onPlan?: () => void;
  now?: number;
}) {
  const { data: profile } = usePublicClub(slug);
  const [hidden, setHidden] = useState(() => snoozed(clubId, now));
  const last = profile?.lastActivityAt ? Date.parse(profile.lastActivityAt) : NaN;
  const days = Math.floor((now - last) / DAY);
  if (hidden || !Number.isFinite(days) || days < QUIET_DAYS) return null;

  function notNow() {
    try { localStorage.setItem(key(clubId), String(now + QUIET_DAYS * DAY)); } catch { /* private mode: hidden for this visit */ }
    setHidden(true);
  }

  return (
    <section aria-label="A quiet club" className="space-y-3 rounded-xl border bg-card p-4">
      <p className="font-semibold">{name} has been quiet for {quietFor(days)}.</p>
      <div className="flex flex-wrap gap-2">
        {onPlan && <Button size="sm" onClick={onPlan}>Plan an event</Button>}
        {writeTo && <Link to={writeTo} className={buttonVariants({ variant: "outline", size: "sm" })}>Write a post</Link>}
        <Button size="sm" variant="ghost" onClick={notNow}>Not now</Button>
      </div>
    </section>
  );
}
