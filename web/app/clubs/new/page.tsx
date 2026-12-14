import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { RequireAuth } from "../../../client/require-auth";
import { CreateClubPage } from "../../../client/create-club";
import { requireMe } from "../../../server/session";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.createClub), robots: { index: false } };   // NS-1 (#1457)

/**
 * For members (E43-S05), but under the public /clubs: not in app/(member), whose folders are whole areas the proxy
 * sends visitors away from (server/member-areas.ts). The same checks, here: the login page for a visitor, RequireAuth.
 */
export default async function Page() {
  await requireMe();
  return <RequireAuth><CreateClubPage /></RequireAuth>;
}
