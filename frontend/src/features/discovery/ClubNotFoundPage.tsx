import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";

/**
 * A club profile that isn't public (deleted, private, never approved, or no such address): one answer for all, so a
 * club's existence isn't leaked (release-1-5-gaps.md NX-3). The Next.js app serves it with a real 404 status.
 */
export function ClubNotFoundPage() {
  return (
    <EmptyState
      pose="confused"
      page
      title="We couldn't find that club."
      description="There's no public club at this address."
      action={<Link to="/clubs" className={buttonVariants()}>Browse clubs</Link>}
    />
  );
}
