import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { OAuthErrorPage } from "../../../client/oauth-error";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.oauthError) };

export default function Page() {
  return <OAuthErrorPage />;
}
