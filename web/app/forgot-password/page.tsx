import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { ForgotPasswordPage } from "../../client/password-reset";

export const metadata: Metadata = { title: docTitle(PAGE_TITLES.forgotPassword), robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <ForgotPasswordPage />;
}
