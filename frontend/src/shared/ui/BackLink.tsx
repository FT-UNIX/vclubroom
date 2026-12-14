import { ChevronLeftIcon } from "lucide-react";
import { type LinkProps, Link } from "@/shared/navigation";
import { previousPath } from "@/shared/lib/previousPath";
import { cn } from "@/shared/lib/utils";

/**
 * The one back link (PK-4, #1176): when the page before this one in the tab is Clubroom's, it goes back in history (the
 * browser restores that page's scroll and data, and the system back gesture doesn't loop); otherwise, a fresh load or a
 * link from elsewhere, it goes to `to`, the page's parent (TZ-5). Never pushes a new entry just to go back.
 */
export function BackLink({ to, onClick, ...rest }: LinkProps) {
  return (
    <Link to={to} {...rest} onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (previousPath() === null) return;                                   // nothing of ours behind: the parent
      event.preventDefault();
      window.history.back();
    }} />
  );
}

/** One look for a page's own back link (phone-web item 4, TZ-5 #1089): a 44 px target, "‹ Label". */
export const BACK_LINK =
  "-ml-1 inline-flex min-h-11 items-center gap-1 rounded-md pr-2 text-sm font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * "‹ Label" for a page with no other way out (the installed app has no browser back button): back in this tab's history
 * when the page before was Clubroom's, else to `to`, as BackLink does.
 */
export function BackTo({ to, label, className }: { to: string; label: string; className?: string }) {
  return (
    <BackLink to={to} className={cn(BACK_LINK, className)}>
      <ChevronLeftIcon aria-hidden="true" className="size-4" />{label}
    </BackLink>
  );
}
