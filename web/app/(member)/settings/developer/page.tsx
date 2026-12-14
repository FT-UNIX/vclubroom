import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { DeveloperSettings } from "../../../../client/settings-developer";

export const metadata: Metadata = { title: docTitle(sectionTitle("developer")) };   // PW-1: the SPA's words

export default function Page() {
  return <DeveloperSettings />;
}
