import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { ConsentPage } from "../../../../client/oauth-consent";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.consent) };

export default function Page() {
  return <ConsentPage />;
}
