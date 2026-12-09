import { ShieldAlertIcon } from "lucide-react";
import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";

/** The 403 page (release-1-5-gaps.md NX-3): the same words wherever someone lands on a page they may not see (RN-2). */
export function ForbiddenView() {
  return (
    <EmptyState
      icon={ShieldAlertIcon}
      title="You don't have access to this page."
      action={<Link to="/" className={buttonVariants({ variant: "outline" })}>Go home</Link>}
    />
  );
}
