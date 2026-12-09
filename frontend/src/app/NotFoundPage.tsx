import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";

/** Any address that isn't a page (release-1-5-gaps.md NX-3): the Next.js app serves it with a real 404 status. */
export function NotFoundPage() {
  return (
    <EmptyState
      pose="confused"
      title="Page not found"
      description="This page doesn't exist, or it moved."
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Link to="/" className={buttonVariants({ variant: "outline" })}>Back home</Link>
          <Link to="/clubs" className={buttonVariants({ variant: "outline" })}>Browse clubs</Link>
        </div>
      }
    />
  );
}
