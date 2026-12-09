import { ShieldAlertIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { usePageTitle } from "@/shared/lib/usePageTitle";

/** The 403 page (release-1-5-gaps.md NX-3): the same words wherever someone lands on a page they may not see (RN-2). */
export function ForbiddenView() {
  // Named here, in the browser: on the Next.js app a refused page's own metadata can reach the head first (E43-S07)
  usePageTitle("No access");
  return (
    <EmptyState
      icon={ShieldAlertIcon}
      page
      title="You don't have access to this page."
      description="Ask an admin if you think you should have access."
      action={<Link to="/" className={buttonVariants()}>Go home</Link>}
    />
  );
}
