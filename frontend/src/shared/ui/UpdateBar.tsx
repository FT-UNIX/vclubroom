import { lazy, Suspense, useSyncExternalStore } from "react";
import { draftsKept } from "@/shared/chat/placeDrafts";
import { BANNER_RANK, useTopBanner } from "./AppBanner";
import { appUpdateState, holdingUnsentFiles, subscribeAppUpdate, subscribeUnsentFiles } from "@/shared/lib/appUpdate";

// #482's size budget: the bar itself (buttons, icons, Reload's draft keeping) loads only when an update shows, as
// LazyPushBridge does; every page carries just this status region and the state it reads (appUpdate.ts, which the API
// client loads anyway)
const Bar = lazy(() => import("./UpdateBarView").then((m) => ({ default: m.UpdateBarView })));

/**
 * UP-1 (EF-4): under the top bar when this tab's code is older than the server's, or a page's file is gone. Not a
 * dialog: the page keeps working. × only for a minor or patch release; a major one stays until Reload.
 */
export function UpdateBar() {
  const { behind, required, hidden, rolledBack } = useSyncExternalStore(subscribeAppUpdate, appUpdateState, appUpdateState);
  const files = useSyncExternalStore(subscribeUnsentFiles, holdingUnsentFiles, () => false);
  // HP-1: the last of the app banners; a higher one keeps it (and its spoken sentence) back until it clears
  const shown = useTopBanner(BANNER_RANK.update, behind && !hidden);
  // FUB-4: the status region is always there (mounted with the shell), so screen readers hear the sentence when it
  // comes; the visible bar with its buttons comes and goes
  // FP-3 (#1611): a rollback never claims an update
  const sentence = shown ? [rolledBack ? "Clubroom went back to its previous version for now. Reload to carry on." : "Clubroom was updated. Reload to get the new version.",
    !draftsKept() ? "Anything you haven't sent will be lost." : files ? "Files you haven't sent will need adding again." : ""].join(" ").trim() : "";
  return (
    <>
      <p role="status" className="sr-only">{sentence}</p>
      {shown && <Suspense fallback={null}><Bar sentence={sentence} required={required} /></Suspense>}
    </>
  );
}
