import type { Metadata } from "next";
import { CantLogInPage } from "../../client/cant-log-in";

export const metadata: Metadata = { title: "Can't log in · Clubroom", robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <CantLogInPage />;
}
