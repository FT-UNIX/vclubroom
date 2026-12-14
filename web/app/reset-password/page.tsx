import type { Metadata } from "next";
import { ResetPasswordPage } from "../../client/password-reset";

// NS-1 (#1457): never indexed, and the token in its address stays out of referrers, as on /sign-in-link
export const metadata: Metadata = { title: "Set a new password · Clubroom", robots: { index: false }, referrer: "no-referrer" };

export default function Page() {
  return <ResetPasswordPage />;
}
