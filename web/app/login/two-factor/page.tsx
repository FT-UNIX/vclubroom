import type { Metadata } from "next";
import { SecondFactorPage } from "../../../client/second-factor";

export const metadata: Metadata = { title: "Two-factor sign-in · Clubroom" };

export default function Page() {
  return <SecondFactorPage />;
}
