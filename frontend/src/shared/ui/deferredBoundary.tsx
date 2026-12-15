import { Component, type ReactNode } from "react";
import { toast } from "sonner";
import { isStaleCodeError, noteStaleCode, whyLoadFailed } from "@/shared/lib/appUpdate";

/** A file that didn't load: stale after a deploy, or the network (offline, a dropped connection). */
export function isLoadFailure(error: unknown): boolean {
  return isStaleCodeError(error)
    || (error instanceof Error && /Failed to fetch|NetworkError|Load failed|Unable to fetch|network error/i.test(String(error)));
}

/**
 * When an on-demand part's code doesn't load (HR-1, the headroom review): after a deploy the old file is gone, so the
 * update bar offers the reload, with no toast; offline, or any other failure, a toast says so. The page stays as it
 * was: the error never reaches the route's error page.
 */
export function sayLoadFailed(error: unknown) {
  // #1699: offline first, and stale only when the server's version really changed (whyLoadFailed)
  void whyLoadFailed(error).then((why) => {
    if (why === "stale") { noteStaleCode(); return; }
    toast.error(why === "offline" ? "You're offline. Try again when you're back." : "Couldn't open this. Try again.");
  });
}

/**
 * Catches a deferred dialog's, menu's or select's failed load: shows `fallback` (its light, closed form) and tells the
 * owner, which remounts it with a new key so the next open loads afresh. Anything else (a bug while rendering) goes on
 * to the page's error boundary, as before, so it's seen and reported, never read as "Couldn't open this".
 */
export class DeferredBoundary extends Component<{ fallback: ReactNode; onFailed: () => void; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown) {
    if (!isLoadFailure(error)) return;
    sayLoadFailed(error);
    this.props.onFailed();
  }
  render() {
    if (this.state.error === null) return this.props.children;
    if (!isLoadFailure(this.state.error)) throw this.state.error;
    return this.props.fallback;
  }
}
