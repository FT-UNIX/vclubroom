import { type ReactNode, useEffect, useState } from "react";

/** F388-1: a load that's done by then says nothing, so fast pages don't chatter. */
export const LOADING_SAY_AFTER_MS = 500;

/**
 * R8I-1 (#1224): a skeleton that speaks. The skeleton region is aria-busy and hidden from screen readers; one polite,
 * visually hidden line beside it (not inside: screen readers hold back what a busy region says) says what's loading
 * ("Loading your clubs…"). Its text arrives after half a second, so it's a change the reader announces, and only for a
 * load slow enough to need it.
 */
export function Loading({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const [say, setSay] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSay(true), LOADING_SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className={className}>
      <span role="status" className="sr-only">{say ? label : ""}</span>
      <div aria-busy="true" aria-hidden="true">{children}</div>
    </div>
  );
}
