import { Link } from "@/shared/navigation";
import { Switch } from "@/shared/ui/switch";
import type { components } from "@/shared/api/schema";
import earlyBird from "./badges/badge-early-bird.svg";
import finisher from "./badges/badge-finisher.svg";
import firstFinish from "./badges/badge-first-finish.svg";
import streak100 from "./badges/badge-streak-100.svg";
import streak30 from "./badges/badge-streak-30.svg";
import streak7 from "./badges/badge-streak-7.svg";
import { useBadges, useShowBadges } from "./api";
import { toast } from "sonner";
import { assetUrl, type BundledImage } from "@/shared/lib/assetUrl";
import { toastError } from "@/shared/ui/toastError";

type Badge = components["schemas"]["GoalBadge"];

/** Badge art (UX, 16 px pixel pins shown at 32 px) and words that say what you did, never a rank (E36-S03). */
const ART: Record<string, BundledImage> = {
  FIRST_FINISH: firstFinish, FINISHER: finisher, EARLY_BIRD: earlyBird, STREAK_7: streak7, STREAK_30: streak30, STREAK_100: streak100,
};

/**
 * Name and words for a badge, in sentence case; streaks count days or weeks, as their challenge does. A club the viewer
 * may not see comes with no slug, name or goal title (#1092): the words then name no club at all.
 */
export function describeBadge(b: Badge): { name: string; says: string } {
  const club = b.clubName ?? "a club";
  const tier = b.kind?.startsWith("STREAK_") ? Number(b.kind.slice(7)) : 0;
  const unit = b.cadence === "WEEKLY" ? "week" : "day";
  switch (b.kind) {
    case "FIRST_FINISH": return { name: "First finish", says: `Finished a first goal in ${club}` };
    case "FINISHER": return { name: "Finisher", says: `Finished 5 goals in ${club}` };
    case "EARLY_BIRD": return { name: "Early bird", says: b.goalTitle ? `Finished ${b.goalTitle} 3 days early` : "Finished 3 days early" };
    default: return { name: `${tier}-${unit} streak`, says: `${tier} ${unit}s in a row${b.clubName ? `: ${b.goalTitle ? `${b.goalTitle}, ` : ""}${b.clubName}` : ""}` };
  }
}

function Pin({ badge }: { badge: Badge }) {
  const art = ART[badge.kind ?? ""];
  if (!art) return null;
  const info = describeBadge(badge);
  return (
    <li className="flex items-center gap-3 rounded-xl border bg-card p-3 text-sm">
      <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-duck-soft">
        <img src={assetUrl(art)} alt="" width={32} height={32} className="[image-rendering:pixelated]" />
      </span>
      <span>
        <span className="font-bold">{info.name}</span>
        {badge.clubSlug && badge.clubName
          ? <span className="text-muted-foreground"> · <Link to={`/c/${badge.clubSlug}`} className="hover:underline">{badge.clubName}</Link></span>
          : !info.says.endsWith(" in a club") && <span className="text-muted-foreground"> · A club badge</span>}
        {/* F409-3: "Finished 5 goals in a club" already says it */}
        <span className="block text-xs text-muted-foreground">{info.says}</span>
      </span>
    </li>
  );
}

/** Someone's badges on their profile, per club (E36-S03). Nothing when they have none or hide them. */
export function BadgeList({ userId }: { userId?: string }) {
  const { data } = useBadges(userId);
  if (!data?.badges?.length) return null;
  return (
    <section aria-labelledby="profile-badges" className="space-y-3">
      <h2 id="profile-badges" className="text-lg font-bold">Badges</h2>
      {data.shown === false && <p className="text-xs text-muted-foreground">Only you see these: they're hidden from your profile.</p>}
      <ul className="grid gap-2 sm:grid-cols-2">{data.badges.map((b, i) => <Pin key={b.clubId ? `${b.clubId}-${b.kind}` : `hidden-${i}`} badge={b} />)}</ul>
    </section>
  );
}

/** Settings: "Show my badges on my profile" (on by default). */
export function BadgeSettings({ userId }: { userId: string }) {
  const { data } = useBadges(userId);
  const show = useShowBadges(userId);
  return (
    <label className="flex items-center justify-between gap-4 text-sm">
      <span>
        <span className="font-medium">Show my badges on my profile</span>
        <span className="block text-xs text-muted-foreground">Badges come from club goals. When hidden, only you see them.</span>
      </span>
      <Switch checked={data?.shown ?? true} busy={show.isPending}
              onCheckedChange={(on) => show.mutate(on, { onError: (e) => toastError(e, "change who sees your badges", { retry: () => show.mutate(on) }) })} />
    </label>
  );
}
