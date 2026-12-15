import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { SignInLinkPage } from "../../client/sign-in-link";

// #1221: never indexed, and the token stays out of referrers
export const metadata: Metadata = { title: docTitle(PAGE_TITLES.signInLink), robots: { index: false }, referrer: "no-referrer" };

export default function Page() {
  return <SignInLinkPage />;
}
