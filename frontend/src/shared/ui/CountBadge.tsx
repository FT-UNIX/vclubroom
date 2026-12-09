import { cn } from "@/shared/lib/utils";

/**
 * Every count of new things (AUDIT P-4, E57-S05): duck yellow in both themes, with a 1 px border in light so it holds
 * against the pale background (PT-4); never red, which is for problems. "99+" past 99, 12 px text at least. Counts
 * that only the browser knows start hidden rather than at 0, and fade in (release-1-5-gaps.md NX-1). `label` names it
 * for screen readers ("3 unread"); without one it's hidden from them, for a control whose own label says it.
 */
export function CountBadge({ count, label, max = 99, className }: { count: number; label?: string; max?: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span aria-label={label} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} data-slot="count-badge"
          className={cn("inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-[#a07f0a] bg-duck px-1.5",
                        "text-xs leading-none font-semibold text-on-duck tabular-nums dark:border-transparent",
                        "animate-in duration-200 fade-in motion-reduce:animate-none", className)}>
      {count > max ? `${max}+` : count}
    </span>
  );
}
