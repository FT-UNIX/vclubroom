import { type ComponentProps, lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { Skeleton } from "@/shared/ui/skeleton";
import { WhenNear } from "@/shared/ui/WhenNear";
import type { BadgeSettings as Eager } from "./BadgeList";

// #1691: last on Profile settings, so it loads when scrolled near or at the first key or press (WhenNear)
const Settings = lazy(() => import("./BadgeList").then((m) => ({ default: m.BadgeSettings })));
// P1691-1: the setting's own words at once (it has no heading: its label is what's read), busy, with a skeleton where
// the switch and its help go
const placeholder = (
  <div aria-busy="true" className="space-y-1">
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="font-medium">Show my badges on my profile</span>
      <Skeleton aria-hidden="true" className="h-5 w-9 rounded-full" />
    </div>
    <Skeleton aria-hidden="true" className="h-5 max-w-sm rounded-sm" />
  </div>
);

/** BadgeSettings, on demand; one that can't load is left out, with the boundary's toast. */
export function BadgeSettings(props: ComponentProps<typeof Eager>) {
  return (
    <WhenNear placeholder={placeholder}>
      <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={placeholder}><Settings {...props} /></Suspense></DeferredBoundary>
    </WhenNear>
  );
}
