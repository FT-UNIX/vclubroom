import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { Navigate } from "@/shared/navigation";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";

/** A club's pages, /c/:slug and below. */
const CLUB_PAGES = /^\/c\/([^/]+)(?:\/.*)?$/;

/** The club address a members' page is under, if it is one. */
export function clubAddressOf(pathname: string): string | undefined {
  const slug = CLUB_PAGES.exec(pathname)?.[1];
  if (!slug) return undefined;
  try { return decodeURIComponent(slug); } catch { return undefined; }
}

/**
 * UXW-68 (#1541): a member's link to a club, opened logged out. A club with a public page shows that page instead
 * (/clubs/:slug/about, address replaced), which offers Log in back to the opened address. Anything else (no such club,
 * waiting, hidden, removed, or no answer from the server) gets the plain Log in page, so nothing leaks and an outage
 * never reads as "no club".
 */
export function ClubLinkLoggedOut({ slug, opened, login }: { slug: string; opened: string; login: string }) {
  const { data, isPending } = useQuery({
    queryKey: ["club-link-logged-out", slug],
    queryFn: async () => (await api.GET("/api/public/clubs/{slug}", { params: { path: { slug } } })).data,
    retry: false,
  });
  if (isPending) return <FullPageSpinner />;
  const now = data?.slug;
  if (!now) return <Navigate to={login} replace />;
  // an old address comes back under the club's address now, so the public page keeps only its own (P1541-3)
  const back = opened.replace(/^\/c\/[^/?#]+/, `/c/${encodeURIComponent(now)}`);
  return <Navigate to={`/clubs/${encodeURIComponent(now)}/about?returnTo=${encodeURIComponent(back)}`} replace />;
}
