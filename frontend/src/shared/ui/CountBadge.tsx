import { cn } from "@/shared/lib/utils";

/**
 * A count of new things (AUDIT P-4, E58-S06): duck yellow, never red (red is for problems), "99+" past 99, 12 px at
 * least. `label` names it for screen readers ("3 unread"); without one it's hidden from them (the link says it).
 */
export function CountBadge({ count, label, max = 99, className }: { count: number; label?: string; max?: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span aria-label={label} aria-hidden={label ? undefined : true} role={label ? "img" : undefined}
          className={cn("inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-duck px-1.5 text-xs leading-none font-semibold text-on-duck tabular-nums", className)}>
      {count > max ? `${max}+` : count}
    </span>
  );
}
