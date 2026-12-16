import type { ComponentProps } from "react";
import { onDemand } from "@/shared/ui/onDemand";
import { Skeleton } from "@/shared/ui/skeleton";
import { useClubGoals } from "./clubGoals";
import type { FeaturedGoalStrip as Eager } from "./FeaturedGoalStrip";

// #1556: the strip (check-in, the tick with Undo, faces, the bar) loads only for a club with a featured goal
// LZ-6 (#1697): a strip that can't load is left out
const Strip = onDemand(() => import("./FeaturedGoalStrip").then((m) => m.FeaturedGoalStrip));

/**
 * FeaturedGoalStrip, loaded when the club has a featured goal. CH-1: nothing moves under the reader, so while it loads
 * a skeleton holds the strip's one-row height (its 44 px button and padding); with nothing featured, nothing shows.
 */
export function FeaturedGoalStrip(props: ComponentProps<typeof Eager>) {
  const { data: goals } = useClubGoals(props.clubId);
  if (!goals?.some((goal) => goal.featured)) return null;
  return <Strip {...props} loading={<Skeleton aria-hidden="true" className="h-[4.25rem] rounded-xl" />} />;
}
