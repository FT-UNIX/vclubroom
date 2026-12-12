import type { Metadata } from "next";
import { PrivacySettings } from "../../../../client/settings-privacy";

export const metadata: Metadata = { title: "Privacy · Clubroom" };

export default function Page() {
  return <PrivacySettings />;
}
