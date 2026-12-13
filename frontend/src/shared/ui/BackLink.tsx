import { type LinkProps, Link } from "@/shared/navigation";
import { previousPath } from "@/shared/lib/previousPath";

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
