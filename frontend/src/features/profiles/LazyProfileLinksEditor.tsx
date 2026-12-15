import { type ComponentProps, lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { Skeleton } from "@/shared/ui/skeleton";
import { WhenNear } from "@/shared/ui/WhenNear";
import type { ProfileLinksEditor as Eager } from "./ProfileLinksEditor";

// #1691: Links sits below the fold on Profile settings (818 px down on a 1280x720 screen), so it and its radio group
// load when it comes into view or at the first key, press, wheel or touch (WhenNear)
const Links = lazy(() => import("./ProfileLinksEditor").then((m) => ({ default: m.ProfileLinksEditor })));

/**
 * P1691-1: the section and its heading at once (as ProfileLinksEditor draws them), busy, over a skeleton of about the
 * rest's height with no links yet (TO REVIEW), so it can be found and nothing below moves when it arrives.
 */
const placeholder = (
  <section aria-labelledby="links-heading" aria-busy="true" className="max-w-lg space-y-3">
    <h2 id="links-heading" className="text-sm font-medium">Links</h2>
    <Skeleton aria-hidden="true" className="h-28 rounded-xl" />
  </section>
);

/** ProfileLinksEditor, on demand; one that can't load is left out, with the boundary's toast (or the update bar). */
export function ProfileLinksEditor(props: ComponentProps<typeof Eager>) {
  return (
    <WhenNear placeholder={placeholder}>
      <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={placeholder}><Links {...props} /></Suspense></DeferredBoundary>
    </WhenNear>
  );
}
