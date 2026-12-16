import { useEffect, useId, useSyncExternalStore } from "react";
import { deviceOnLisbonTime } from "./dates";

/** The words, exactly (PT-28). */
export const LISBON_NOTE = " (Lisbon time)";

let claim: { path: string; owner: string } | null = null;
const never = () => () => {};

/**
 * PT-28: when the device's clock isn't Lisbon's, the first time shown on a screen says " (Lisbon time)" after it, and
 * no other: "Busy until 04:00 (Lisbon time)". Returns the words to append, or "" (also on the server, which can't know
 * the device's zone, so the first render matches).
 */
export function useLisbonNote(): string {
  const id = useId();
  const away = useSyncExternalStore(never, () => !deviceOnLisbonTime(), () => false);
  useEffect(() => () => {
    if (claim?.owner === id) claim = null;
  }, [id]);
  if (!away) return "";
  const path = window.location.pathname;
  if (!claim || claim.path !== path) claim = { path, owner: id };
  return claim.owner === id ? LISBON_NOTE : "";
}
