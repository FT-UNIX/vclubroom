import type { Metadata } from "next";
import { SecondFactorPage } from "../../../client/auth";

export const metadata: Metadata = { title: "Two-factor sign-in · Clubroom" };

export default function Page() {
  return <SecondFactorPage />;
}
