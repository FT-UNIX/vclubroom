import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { ProfileSettings } from "../../../../client/settings-profile";

export const metadata: Metadata = { title: docTitle(sectionTitle("profile")) };   // PW-1: the SPA's words

export default function Page() {
  return <ProfileSettings />;
}
