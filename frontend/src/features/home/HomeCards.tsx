import { useMyInvitations, OwnershipInvitations } from "@/features/membership";
import { BusyHomeCard, useBusyForDays } from "@/features/presence";

/**
 * LY-8 (#1208): the cards above Home's content, in this order, at most two:
 * 1. Waiting on you: an ownership invitation (always shows while open);
 * 2. Clubroom has been updated (AN-3), once per account: it takes a place in the two, and hides nothing after it;
 * 3. Getting started, with the welcome (while it shows, 4 to 6 don't);
 * 4. Busy for days (FC-2), long Busy with no end, or long Invisible (R10R-1);
 * 5. While you were away (FC-7);
 * 6. Your clubs are quiet this week (QS-2), only when 5 isn't showing.
 * Set here and nowhere else: a new card gets its place in this list.
 */
export const HOME_CARD_ORDER = ["waiting", "updated", "gettingStarted", "busy", "away", "quiet"] as const;
export type HomeCard = (typeof HOME_CARD_ORDER)[number];

export function pickHomeCards(applies: Partial<Record<HomeCard, boolean>>): HomeCard[] {
  let cards: HomeCard[] = HOME_CARD_ORDER.filter((card) => applies[card]);
  if (cards.includes("gettingStarted")) cards = cards.filter((card) => card !== "busy" && card !== "away" && card !== "quiet");
  if (cards.includes("away")) cards = cards.filter((card) => card !== "quiet");
  return cards.slice(0, 2);
}

/**
 * Home's cards, picked by LY-8. Clubroom has been updated (AN-3), Getting started (FD-4, #1195), While you were
 * away (FC-7) and quiet clubs (QS-2's card) aren't built yet: they join HOME_CARD_ORDER's list here when they are.
 */
export function HomeCards() {
  const { data: invitations } = useMyInvitations();
  const busy = useBusyForDays();
  const shown = pickHomeCards({ waiting: (invitations?.length ?? 0) > 0, busy });
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {shown.map((card) => card === "waiting" ? <OwnershipInvitations key={card} />
        : card === "busy" ? <BusyHomeCard key={card} /> : null)}
    </div>
  );
}
