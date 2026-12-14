import type { Metadata } from "next";
import { ForgotPasswordPage } from "../../client/password-reset";

export const metadata: Metadata = { title: "Forgot your password? · Clubroom", robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <ForgotPasswordPage />;
}
