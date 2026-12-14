import type { Metadata } from "next";
import { LoginPage } from "../../client/login";

export const metadata: Metadata = { title: "Log in · Clubroom", robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <LoginPage />;
}
