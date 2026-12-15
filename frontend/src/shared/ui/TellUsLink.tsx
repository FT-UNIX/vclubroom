import { QueryClientContext } from "@tanstack/react-query";
import { useContext } from "react";
import { Link } from "@/shared/navigation";
import { currentPageForReport } from "@/shared/lib/pageForReport";

/**
 * HR-6: where "Tell us about it" goes. Logged in: the Help & feedback form with Something doesn't work chosen and what
 * happened (the page, the time, the error ID) filled in. Logged out: Can't log in with Something else chosen; never a
 * support@ address (U-204 A).
 */
export function tellUsHref(loggedIn: boolean, context: { page?: string; errorId?: string; at?: Date } = {}): string {
  if (!loggedIn) return "/cant-log-in?what=OTHER";
  const params = new URLSearchParams({ type: "BUG", at: (context.at ?? new Date()).toISOString() });
  const page = context.page ?? currentPageForReport();                     // #1486: no tokens
  if (page) params.set("from", page);
  if (context.errorId) params.set("errorId", context.errorId);
  return `/support/new?${params}`;
}

/** The text link under an error that trying again won't fix (HR-6, EF-7). Logged in = the account is in the cache. */
export function TellUsLink({ errorId }: { errorId?: string }) {
  const loggedIn = !!useContext(QueryClientContext)?.getQueryData(["me"]);           // no client (a crash above it): logged out
  return (
    <Link to={tellUsHref(loggedIn, { errorId })} className="text-sm text-link underline underline-offset-4">Tell us about it</Link>
  );
}
