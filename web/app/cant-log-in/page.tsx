import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { CantLogInPage } from "../../client/cant-log-in";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.cantLogIn), robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <CantLogInPage />;
}
