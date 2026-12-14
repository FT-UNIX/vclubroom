import type { Metadata } from "next";
import { SecondFactorPage } from "../../../client/second-factor";

export const metadata: Metadata = { title: "Two-factor login · Clubroom", robots: { index: false } };   // NS-1 (#1457)

export default function Page() {
  return <SecondFactorPage />;
}
