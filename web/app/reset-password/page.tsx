import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { ResetPasswordPage } from "../../client/password-reset";

// NS-1 (#1457): never indexed, and the token in its address stays out of referrers, as on /sign-in-link
export const metadata: Metadata = { title: docTitle(PAGE_TITLES.setPassword), robots: { index: false }, referrer: "no-referrer" };

export default function Page() {
  return <ResetPasswordPage />;
}
