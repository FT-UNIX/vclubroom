import type { Metadata } from "next";
import { docTitle } from "@/shared/lib/pageTitles";
import { sectionTitle } from "@/app/settings/sections";
import { AppearanceSettings } from "../../../../client/settings-appearance";

export const metadata: Metadata = { title: docTitle(sectionTitle("appearance")) };   // PW-1: the SPA's words

export default function Page() {
  return <AppearanceSettings />;
}
