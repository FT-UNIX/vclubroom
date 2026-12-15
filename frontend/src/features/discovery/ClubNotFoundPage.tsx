import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";

/** The tab title that goes with it (the page that shows it sets it, so its own title doesn't win). */
export const CLUB_NOT_FOUND_TITLE = "Page isn't available";

/**
 * UXW-69 (#1541): the one "no club here" page, for a public profile (/clubs/:slug/about) and for a club's pages a
 * logged-in person can't see: the same words whether the club is missing, waiting, hidden or removed, so nothing hints
 * that one exists (HC-5, NX-3). The Next.js app serves it with a real 404 status.
 */
export function ClubNotFoundPage() {
  return (
    <EmptyState
      pose="confused"
      page
      title="This page isn't available."
      description="There's no club at this address."
      action={(
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/" className={buttonVariants()}>Back home</Link>
          <Link to="/clubs" className={buttonVariants({ variant: "outline" })}>Browse clubs</Link>
        </div>
      )}
    />
  );
}
