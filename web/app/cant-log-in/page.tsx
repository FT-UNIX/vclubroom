import type { Metadata } from "next";
import { CantLogInPage } from "../../client/cant-log-in";

export const metadata: Metadata = { title: "Can't log in · Clubroom" };

export default function Page() {
  return <CantLogInPage />;
}
