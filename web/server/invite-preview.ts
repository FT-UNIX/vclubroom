import type { Metadata } from "next";
import { SITE_NAME } from "./metadata";
import { isolate } from "@/shared/lib/bidi";

/*
 * #1128 (DV2-10): an invite link's tab and share preview, the same as the backend's preview head
 * (/api/public/invites/{token}/preview.html, where nginx sends link-preview bots for now). A visible club names
 * itself; a pending or archived one says so; anything else (unknown, expired, used up, revoked, rejected, hidden, or
 * no answer) gets the neutral site card, never "invite" and never the club's name. Never in search results.
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const TIMEOUT_MS = 2_000;
const SHARE_CARD = { url: "/share-card.png", width: 1200, height: 630, alt: SITE_NAME, type: "image/png" };
export const NEUTRAL_DESCRIPTION = "Clubs and events at 42 Lisboa.";

type PublicInvite = {
  state?: "ACTIVE" | "PENDING" | "ARCHIVED" | "UNAVAILABLE";
  club?: { name?: string; pictureUrl?: string | null; tagline?: string | null; memberCount?: number | null } | null;
};

async function publicInvite(token: string, visitor: Record<string, string>): Promise<PublicInvite | undefined> {
  try {
    const response = await fetch(`${ORIGIN}/api/public/invites/${encodeURIComponent(token)}`,
      { cache: "no-store", headers: visitor, signal: AbortSignal.timeout(TIMEOUT_MS) });   // a token: never kept, never shared
    return response.ok ? (await response.json()) as PublicInvite : undefined;
  } catch {
    return undefined;
  }
}

function card(title: string, description: string, image?: string | null): Metadata {
  const images = [image ? { url: image, alt: title } : SHARE_CARD];
  return {
    title, description, robots: { index: false, follow: false },
    openGraph: { title, description, siteName: SITE_NAME, type: "website", locale: "en", images },
    twitter: { card: image ? "summary" : "summary_large_image", title, description, images },
  };
}

/** `visitor`: the visiting person's address headers (server/visitor.ts), for the API's per-address limit (#1467). */
export async function inviteMetadata(token: string, visitor: Record<string, string> = {}): Promise<Metadata> {
  const invite = await publicInvite(token, visitor);
  const name = invite?.club?.name;
  if (!name) return card(SITE_NAME, NEUTRAL_DESCRIPTION);
  const title = `${isolate(name)} on ${SITE_NAME}`;   // PT-8: a right-to-left name stays whole in the preview
  switch (invite.state) {
    case "ACTIVE": {
      const members = invite.club?.memberCount != null && invite.club.memberCount >= 10 ? ` ${invite.club.memberCount} members.` : "";
      return card(title, invite.club?.tagline || `Join ${isolate(name)}, a club at 42 Lisboa.${members}`, invite.club?.pictureUrl);
    }
    case "PENDING": return card(title, `${isolate(name)} is moving to ${SITE_NAME}. Opens soon.`, invite.club?.pictureUrl);
    case "ARCHIVED": return card(title, `${isolate(name)} was archived, so it isn't taking members.`, invite.club?.pictureUrl);
    default: return card(SITE_NAME, NEUTRAL_DESCRIPTION);
  }
}
