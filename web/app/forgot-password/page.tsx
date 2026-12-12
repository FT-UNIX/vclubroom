import type { Metadata } from "next";
import { ForgotPasswordPage } from "../../client/password-reset";

export const metadata: Metadata = { title: "Forgot your password? · Clubroom" };

export default function Page() {
  return <ForgotPasswordPage />;
}
