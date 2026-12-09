import type { Metadata } from "next";
import { ProfileSettings } from "../../../../client/settings-profile";

export const metadata: Metadata = { title: "Profile · Clubroom" };

export default function Page() {
  return <ProfileSettings />;
}
