import { Link } from "@/shared/navigation";
import { useChangelog } from "./api";
import { appVersion } from "./appVersion";

/** At the bottom of every page (E19): the community rules (E42-S09), the API's documentation, whether the platform works, what changed, the version. */
export function SiteFooter() {
  const { data } = useChangelog();
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-1 pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))] py-6 text-sm text-muted-foreground">
        <span>{appVersion(data?.current, "v")}</span>
        <nav aria-label="Platform" className="flex flex-wrap gap-x-4 [&>a]:any-pointer-coarse:inline-flex [&>a]:any-pointer-coarse:min-h-11 [&>a]:any-pointer-coarse:min-w-11 [&>a]:any-pointer-coarse:items-center">
          <Link to="/rules" className="hover:text-foreground">Community rules</Link>
          <Link to="/privacy" className="hover:text-foreground">Privacy</Link>
          {/* F271-2 (#1368): the app's own API reference, no full page load */}
          <Link to="/developers/api" className="hover:text-foreground">API docs</Link>
          <Link to="/status" className="hover:text-foreground">Status</Link>
          <Link to="/whats-new" className="hover:text-foreground">What's new</Link>
        </nav>
      </div>
    </footer>
  );
}
