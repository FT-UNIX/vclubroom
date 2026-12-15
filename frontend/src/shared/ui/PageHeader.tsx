import type { ReactNode } from "react";
import { usePageTitle } from "@/shared/lib/usePageTitle";

/**
 * Title row at the top of every page; `actions` sits on the right (buttons, filters). Pages inside a club pass
 * level 2: the club's name is their h1 (ClubLayout).
 */
export function PageHeader({ title, description, actions, level = 1, section, headingId }: {
  title: string;
  /** For focus to land on, as after a row is removed (PT-2). */
  headingId?: string;
  /** R7F-14: the area it sits in, in the tab's title only: "Settings › Notifications · Clubroom". */
  section?: string;
  description?: ReactNode;
  actions?: ReactNode;
  level?: 1 | 2;
}) {
  const Heading = level === 2 ? "h2" : "h1";
  usePageTitle(section ? `${section} › ${title}` : title);
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <Heading id={headingId} tabIndex={headingId ? -1 : undefined} dir="auto" className="text-2xl font-semibold tracking-tight outline-hidden">{title}</Heading>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}