import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Duck, type DuckPose } from "./Duck";
import { cn } from "@/shared/lib/utils";

/**
 * Friendly placeholder for empty lists, missing pages and errors: a duck pose (or an icon), a short title,
 * one sentence and at most one action. Show one duck per screen.
 */
export function EmptyState({ icon: Icon, pose, title, description, action, page = false, titleId }: {
  icon?: LucideIcon;
  /** Duck pose instead of the icon: clipboard (something to fill), nap (nothing new), confused (errors), idle. */
  pose?: DuckPose;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** A whole page (404, 403, an error): the title is the page's h1, in the display face even with an icon. */
  page?: boolean;
  /** The title as a focus target (tabIndex -1) with this id, for a step that ends here ("Request sent", WZ-1). */
  titleId?: string;
}) {
  const Heading = page ? "h1" : "h2";
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
      {pose ? <Duck pose={pose} size={80} /> : Icon && <Icon className="size-8 text-muted-foreground" aria-hidden="true" />}
      <Heading id={titleId} tabIndex={titleId ? -1 : undefined}
               className={cn(pose || page ? "font-display text-[1.75rem] leading-none font-normal" : "text-lg font-semibold", titleId && "outline-hidden")}>{title}</Heading>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}
