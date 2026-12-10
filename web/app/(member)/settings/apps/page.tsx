import type { Metadata } from "next";
import { ConnectedAppsSettings } from "../../../../client/settings-apps";

export const metadata: Metadata = { title: "Connected apps · Clubroom" };

export default function Page() {
  return <ConnectedAppsSettings />;
}
