import type { Metadata } from "next";
import { SecuritySettings } from "../../../../client/settings-security";

export const metadata: Metadata = { title: "Security · Clubroom" };

export default function Page() {
  return <SecuritySettings />;
}
