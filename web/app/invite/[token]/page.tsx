import type { Metadata } from "next";
import { headers } from "next/headers";
import { InviteLinkPage } from "../../../client/invite";
import { inviteMetadata } from "../../../server/invite-preview";
import { visitorHeaders } from "../../../server/visitor";

/**
 * #1128: public, outside (member) and its login gate, so a visitor sees the club first; Join and Ask to join go
 * through Log in with returnTo. Its tab and share preview follow DV2-10 (server/invite-preview.ts); never in search.
 */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  return inviteMetadata((await params).token, visitorHeaders(await headers()));
}

export default function Page() {
  return <InviteLinkPage />;
}
