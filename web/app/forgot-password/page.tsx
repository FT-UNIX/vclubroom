import type { Metadata } from "next";
import { ForgotPasswordPage } from "../../client/auth";

export const metadata: Metadata = { title: "Forgot your password? · Clubroom" };

export default function Page() {
  return <ForgotPasswordPage />;
}
