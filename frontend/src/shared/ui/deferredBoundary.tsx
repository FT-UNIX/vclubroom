import { Component, type ReactNode } from "react";
import { toast } from "sonner";
import { isStaleCodeError, noteStaleCode } from "@/shared/lib/appUpdate";

/**
 * When an on-demand part's code doesn't load (HR-1, the headroom review): after a deploy the old file is gone, so the
 * update bar offers the reload, with no toast; offline, or any other failure, a toast says so. The page stays as it
 * was: the error never reaches the route's error page.
 */
export function sayLoadFailed(error: unknown) {
  if (isStaleCodeError(error)) { noteStaleCode(); return; }
  toast.error(typeof navigator !== "undefined" && navigator.onLine === false
    ? "You're offline. Try again when you're back." : "Couldn't open this. Try again.");
}

/**
 * Catches a deferred dialog's, menu's or select's failed load: shows `fallback` (its light, closed form) and tells the
 * owner, which remounts it with a new key so the next open loads afresh.
 */
export class DeferredBoundary extends Component<{ fallback: ReactNode; onFailed: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    sayLoadFailed(error);
    this.props.onFailed();
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
