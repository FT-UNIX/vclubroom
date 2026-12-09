import type { Metadata } from "next";
import { LoginPage } from "../../client/login";

export const metadata: Metadata = { title: "Log in · Clubroom" };

export default function Page() {
  return <LoginPage />;
}
