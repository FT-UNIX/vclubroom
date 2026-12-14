import type { Metadata } from "next";
import { AboutSettings } from "../../../../client/settings-about";

export const metadata: Metadata = { title: "About · Clubroom" };

export default function Page() {
  return <AboutSettings />;
}
