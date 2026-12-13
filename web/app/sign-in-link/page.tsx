import type { Metadata } from "next";
import { SignInLinkPage } from "../../client/sign-in-link";

// #1221: never indexed, and the token stays out of referrers
export const metadata: Metadata = { title: "Log in with a link · Clubroom", robots: { index: false }, referrer: "no-referrer" };

export default function Page() {
  return <SignInLinkPage />;
}
