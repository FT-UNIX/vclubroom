import type { Metadata } from "next";
import { NewTicketPage } from "../../../../client/support-new";

export const metadata: Metadata = { title: "New ticket · Clubroom" };

export default function Page() {
  return <NewTicketPage />;
}
