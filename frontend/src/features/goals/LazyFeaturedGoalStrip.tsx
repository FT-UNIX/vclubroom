import { type ComponentProps, lazy, Suspense } from "react";
import { Skeleton } from "@/shared/ui/skeleton";
import { useClubGoals } from "./api";
import type { FeaturedGoalStrip as Eager } from "./FeaturedGoalStrip";

// #1556: the strip (check-in, the tick with Undo, faces, the bar) loads only for a club with a featured goal
const Strip = lazy(() => import("./FeaturedGoalStrip").then((m) => ({ default: m.FeaturedGoalStrip })));

/**
 * FeaturedGoalStrip, loaded when the club has a featured goal. CH-1: nothing moves under the reader, so while it loads
 * a skeleton holds the strip's one-row height (its 44 px button and padding); with nothing featured, nothing shows.
 */
export function FeaturedGoalStrip(props: ComponentProps<typeof Eager>) {
  const { data: goals } = useClubGoals(props.clubId);
  if (!goals?.some((goal) => goal.featured)) return null;
  return (
    <Suspense fallback={<Skeleton aria-hidden="true" className="h-[4.25rem] rounded-xl" />}>
      <Strip {...props} />
    </Suspense>
  );
}
