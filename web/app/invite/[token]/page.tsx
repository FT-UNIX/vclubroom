import type { Metadata } from "next";
import { InviteLinkPage } from "../../../client/invite";

// #1128: public (a visitor sees the club first), but never in search results. Link previews come from the backend's
// preview head for now (nginx sends the bots there); generateMetadata takes over when Next serves production (#528).
export const metadata: Metadata = { title: "Invite · Clubroom", robots: { index: false, follow: false } };

export default function Page() {
  return <InviteLinkPage />;
}
