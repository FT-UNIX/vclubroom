import type { Metadata } from "next";
import { AppearanceSettings } from "../../../../client/settings-appearance";

export const metadata: Metadata = { title: "Appearance · Clubroom" };

export default function Page() {
  return <AppearanceSettings />;
}
