import { cn } from "@/shared/lib/utils";
import { CURRENT_TAB } from "@/shared/ui/currentMark";

/** Shared look of navigation links in the top bar, club sidebar and admin nav. */
export function navLinkClass({ isActive }: { isActive: boolean }) {
  return cn(
    "rounded-md px-3 py-1.5 text-sm font-medium transition-colors hover:bg-muted",
    isActive ? CURRENT_TAB : "text-muted-foreground",                   // UXW-41: the bar under it, not the hover fill
  );
}