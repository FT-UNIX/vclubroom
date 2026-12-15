import { type ComponentProps, lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { Skeleton } from "@/shared/ui/skeleton";
import { WhenNear } from "@/shared/ui/WhenNear";
import type { ProfileLinksEditor as Eager } from "./ProfileLinksEditor";

// #1691: Links sits below the fold on Profile settings (818 px down on a 1280x720 screen), so it and its radio group
// load when it comes into view or at the first key, press, wheel or touch (WhenNear)
const Links = lazy(() => import("./ProfileLinksEditor").then((m) => ({ default: m.ProfileLinksEditor })));

/** About the section's height with no links yet (TO REVIEW), so nothing below moves when it arrives. */
const placeholder = <Skeleton aria-hidden="true" className="h-36 max-w-lg rounded-xl" />;

/** ProfileLinksEditor, on demand; one that can't load is left out, with the boundary's toast (or the update bar). */
export function ProfileLinksEditor(props: ComponentProps<typeof Eager>) {
  return (
    <WhenNear placeholder={placeholder}>
      <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={placeholder}><Links {...props} /></Suspense></DeferredBoundary>
    </WhenNear>
  );
}
