import type { Metadata } from "next";
import { CalendarSettings } from "../../../../client/settings-calendar";

export const metadata: Metadata = { title: "Calendar · Clubroom" };

export default function Page() {
  return <CalendarSettings />;
}
