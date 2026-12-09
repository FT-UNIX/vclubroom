import type { Metadata } from "next";
import { LoginPage } from "../../client/auth";

export const metadata: Metadata = { title: "Log in · Clubroom" };

export default function Page() {
  return <LoginPage />;
}
