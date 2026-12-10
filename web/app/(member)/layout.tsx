import type { Metadata } from "next";
import type { ReactNode } from "react";
import { RequireAuth } from "../../client/require-auth";
import { requireMe } from "../../server/session";

/** Members' pages are private: never in search results, whatever a page answers (#828: its "not found" ones too). */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Pages for logged-in members (E43-S03). Logged out: a redirect to the login page on the server (NX-3). Logged in:
 * RequireAuth still runs in the browser for what only it shows: a forced new password, an admin's two-factor setup,
 * the welcome dialog, and the login page again if the session ends while the page is open.
 */
export default async function MemberLayout({ children }: { children: ReactNode }) {
  await requireMe();
  return <RequireAuth>{children}</RequireAuth>;
}
