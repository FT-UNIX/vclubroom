import type { Metadata } from "next";
import { SecuritySettings } from "../../../../client/settings-security";

export const metadata: Metadata = { title: "Account and security · Clubroom" };

export default function Page() {
  return <SecuritySettings />;
}
