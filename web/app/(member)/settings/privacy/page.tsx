import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { PrivacySettings } from "../../../../client/settings-privacy";

export const metadata: Metadata = { title: docTitle(sectionTitle("privacy")) };   // PW-1: the SPA's words

export default function Page() {
  return <PrivacySettings />;
}
