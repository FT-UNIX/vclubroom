import type { Metadata } from "next";
import { CantLogInPage } from "../../client/auth";

export const metadata: Metadata = { title: "Can't log in · Clubroom" };

export default function Page() {
  return <CantLogInPage />;
}
