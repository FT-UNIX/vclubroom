import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { SecondFactorPage } from "../../../client/second-factor";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.twoFactor), robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <SecondFactorPage />;
}
