import { type ReactNode, useState } from "react";
import { cn } from "@/shared/lib/utils";

/**
 * Every count of new things (AUDIT P-4, E57-S05): duck yellow in both themes, with a 1 px border in light so it holds
 * against the pale background (PT-4); never red, which is for problems. "99+" past 99, 12 px text at least. Counts
 * that only the browser knows start hidden rather than at 0, and fade in (release-1-5-gaps.md NX-1). `label` names it
 * for screen readers ("3 unread"); without one it's hidden from them, for a control whose own label says it.
 * `appear={false}` skips the fade for a badge that replaces one already on screen (E43-S13: the bell's menu swapping in
 * its trigger); it's read once, so a badge that shows up later still fades in.
 */
export function CountBadge({ count, label, max = 99, phoneMax, className, appear = true }: {
  count: number; label?: string; max?: number; className?: string; appear?: boolean;
  /** UXM-126 (#1809): a lower cap below md, where the badge sits on a phone's bell ("9+"). */
  phoneMax?: number;
}) {
  if (count <= 0) return null;
  return <Badge count={count} label={label} max={max} phoneMax={phoneMax} className={className} appear={appear} />;
}

function Badge({ count, label, max, phoneMax, className, appear }: {
  count: number; label?: string; max: number; phoneMax?: number; className?: string; appear: boolean;
}) {
  const capped = (cap: number) => (count > cap ? `${cap}+` : count);
  const [fade] = useState(appear);
  return (
    <span aria-label={label} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} data-slot="count-badge"
          className={cn("inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-[#a07f0a] bg-duck px-1.5",
                        "text-xs leading-none font-semibold text-on-duck tabular-nums dark:border-transparent",
                        fade && "animate-in duration-200 fade-in motion-reduce:animate-none", className)}>
      {phoneMax === undefined ? capped(max) : <><span className="md:hidden">{capped(phoneMax)}</span><span className="max-md:hidden">{capped(max)}</span></>}
    </span>
  );
}

/**
 * NX-1 (#717): where a count arrives after the first paint, next to words in a row (the top bar's Messages and People),
 * its place is kept from the start: a fixed slot the badge sits in, so nothing beside it moves when it shows or grows
 * ("99+" reaches past the slot's right edge rather than pushing the row).
 */
export function BadgeSlot({ children }: { children: ReactNode }) {
  return <span data-slot="badge-slot" className="relative inline-block h-5 w-5 shrink-0 [&>*]:absolute [&>*]:top-0 [&>*]:left-0">{children}</span>;
}
