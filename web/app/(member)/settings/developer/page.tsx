import type { Metadata } from "next";
import { DeveloperSettings } from "../../../../client/settings-developer";

export const metadata: Metadata = { title: "Developer · Clubroom" };

export default function Page() {
  return <DeveloperSettings />;
}
