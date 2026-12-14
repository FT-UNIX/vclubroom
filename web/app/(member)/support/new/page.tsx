import type { Metadata } from "next";
import { NewTicketPage } from "../../../../client/support-new";

export const metadata: Metadata = { title: "New request · Clubroom" };

export default function Page() {
  return <NewTicketPage />;
}
