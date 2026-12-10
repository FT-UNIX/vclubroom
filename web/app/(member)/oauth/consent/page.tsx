import type { Metadata } from "next";
import { ConsentPage } from "../../../../client/oauth-consent";

export const metadata: Metadata = { title: "Connect an app · Clubroom" };

export default function Page() {
  return <ConsentPage />;
}
