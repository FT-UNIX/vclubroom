import type { ReactNode } from "react";

/**
 * PT-8, #1233: the markup form of isolate(): a name keeps its own direction without moving the words around it, and
 * browser translation leaves it as it is (PT-28: names aren't translated).
 */
export function Bdi({ children, className }: { children: ReactNode; className?: string }) {
  return <bdi translate="no" className={className}>{children}</bdi>;
}
