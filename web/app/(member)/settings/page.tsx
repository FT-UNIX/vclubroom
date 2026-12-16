import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { SettingsIndex } from "../../../client/settings-index";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.settings) };

export default function Page() {
  return <SettingsIndex />;
}
