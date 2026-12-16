import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { SecuritySettings } from "../../../../client/settings-security";

export const metadata: Metadata = { title: docTitle(sectionTitle("security")) };   // PW-1: the SPA's words

export default function Page() {
  return <SecuritySettings />;
}
