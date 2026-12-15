import { Component, lazy, type ReactNode, Suspense, useEffect, useSyncExternalStore } from "react";
import { draftsKept } from "@/shared/chat/placeDrafts";
import { BANNER_RANK, useTopBanner } from "./AppBanner";
import { appUpdateState, holdingUnsentFiles, subscribeAppUpdate, subscribeUnsentFiles } from "@/shared/lib/appUpdate";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";

// #482's size budget: the bar itself (buttons, icons, Reload's draft keeping) loads only when an update shows, as
// LazyPushBridge does; every page carries just this status region and the state it reads (appUpdate.ts, which the API
// client loads anyway)
// #1696: the bar shows exactly when this tab's files may be gone (after a deploy), so its own file is fetched at idle
// after the first load, and if it still can't load, a plain bar built in here says the same with Reload
let importBar = () => import("./UpdateBarView");
const Bar = lazy(() => importBar().then((m) => ({ default: m.UpdateBarView })));

/** For tests: how the bar's file is fetched. */
export function setUpdateBarImportForTests(next: typeof importBar) {
  importBar = next;
}

/** The bar with nothing loaded on demand: the sentence and Reload (#1696's last resort, and while the real one comes). */
function PlainBar({ sentence }: { sentence: string }) {
  return (
    <div className="border-b bg-muted/60">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 py-2 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] text-sm">
        <span aria-hidden="true" className="min-w-0 flex-1">{sentence}</span>
        <button type="button" onClick={reloadForUpdate}
                className="min-h-8 rounded-lg border bg-background px-2.5 font-semibold outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring pointer-coarse:min-h-11">
          Reload
        </button>
      </div>
    </div>
  );
}

/** The real bar's file didn't come: the plain one, never the app's error page. */
class BarFailed extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/**
 * UP-1 (EF-4): under the top bar when this tab's code is older than the server's, or a page's file is gone. Not a
 * dialog: the page keeps working. × only for a minor or patch release; a major one stays until Reload.
 */
export function UpdateBar() {
  const { behind, required, hidden, rolledBack } = useSyncExternalStore(subscribeAppUpdate, appUpdateState, appUpdateState);
  const files = useSyncExternalStore(subscribeUnsentFiles, holdingUnsentFiles, () => false);
  // #1696: fetched while this tab's files are still the server's, so it's here when a deploy makes it needed
  useEffect(() => {
    const warm = () => void importBar().catch(() => undefined);
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 10_000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(warm, 3000);
    return () => clearTimeout(id);
  }, []);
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
      {shown && (
        <BarFailed fallback={<PlainBar sentence={sentence} />}>
          <Suspense fallback={<PlainBar sentence={sentence} />}><Bar sentence={sentence} required={required} /></Suspense>
        </BarFailed>
      )}
    </>
  );
}
