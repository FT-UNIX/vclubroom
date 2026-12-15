import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { LoginPage } from "../../client/login";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.logIn), robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <LoginPage />;
}
