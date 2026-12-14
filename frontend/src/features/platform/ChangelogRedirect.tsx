import { Navigate, useLocation } from "@/shared/navigation";

/** /changelog and /changelog#… (#1562, AN-6c): What's new took its place; the anchor comes along. */
export function ChangelogRedirect() {
  const { hash } = useLocation();
  return <Navigate to={`/whats-new${hash}`} replace />;
}
