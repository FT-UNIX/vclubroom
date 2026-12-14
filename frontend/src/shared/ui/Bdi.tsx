import type { ReactNode } from "react";

/** PT-8, #1233: the markup form of isolate(): a name keeps its own direction without moving the words around it. */
export function Bdi({ children, className }: { children: ReactNode; className?: string }) {
  return <bdi className={className}>{children}</bdi>;
}
