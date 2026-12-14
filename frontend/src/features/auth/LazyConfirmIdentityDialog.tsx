import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { confirmAsked, subscribeConfirm } from "@/shared/lib/confirmIdentity";

// The size budget (E43-S15): the dialog (CodeField, the password and 42 views) loads the first time an action asks
// "Confirm it's you", not with every page; the shell carries only this and the store it reads
const Dialog = lazy(() => import("./ConfirmIdentityDialog").then((m) => ({ default: m.ConfirmIdentityDialog })));

/** ConfirmIdentityDialog, loaded on the first ask and then kept mounted, so closing still animates (like ReportDialog). */
export function ConfirmIdentityDialog() {
  const asked = !!useSyncExternalStore(subscribeConfirm, confirmAsked, () => null);
  const [opened, setOpened] = useState(asked);
  if (asked && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><Dialog /></Suspense>;
}
