import type { Metadata } from "next";
import { ResetPasswordPage } from "../../client/password-reset";

export const metadata: Metadata = { title: "Set a new password · Clubroom" };

export default function Page() {
  return <ResetPasswordPage />;
}
