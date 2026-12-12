import type { ReactNode } from "react";

/** One part of a Settings page; `id` keeps deep links (/settings/privacy#blocked) working. */
export function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20 space-y-3">
      <h2 id={`${id}-heading`} className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}
