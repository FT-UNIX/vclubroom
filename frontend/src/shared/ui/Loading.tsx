import type { ReactNode } from "react";

/**
 * R8I-1 (#1224): a skeleton that speaks. The region is aria-busy, one polite, visually hidden line says what's loading
 * ("Loading your clubs…"), and the skeleton itself stays hidden from screen readers.
 */
export function Loading({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div aria-busy="true" className={className}>
      <span role="status" className="sr-only">{label}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}
