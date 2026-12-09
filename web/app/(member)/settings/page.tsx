import type { Metadata } from "next";
import { SettingsIndex } from "../../../client/settings-index";

export const metadata: Metadata = { title: "Settings · Clubroom" };

export default function Page() {
  return <SettingsIndex />;
}
