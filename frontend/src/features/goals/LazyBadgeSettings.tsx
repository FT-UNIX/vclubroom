import { type ComponentProps, lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { Skeleton } from "@/shared/ui/skeleton";
import { WhenNear } from "@/shared/ui/WhenNear";
import type { BadgeSettings as Eager } from "./BadgeList";

// #1691: last on Profile settings, so it loads when scrolled near or at the first key or press (WhenNear)
const Settings = lazy(() => import("./BadgeList").then((m) => ({ default: m.BadgeSettings })));
const placeholder = <Skeleton aria-hidden="true" className="h-14 max-w-lg rounded-xl" />;

/** BadgeSettings, on demand; one that can't load is left out, with the boundary's toast. */
export function BadgeSettings(props: ComponentProps<typeof Eager>) {
  return (
    <WhenNear placeholder={placeholder}>
      <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={placeholder}><Settings {...props} /></Suspense></DeferredBoundary>
    </WhenNear>
  );
}
