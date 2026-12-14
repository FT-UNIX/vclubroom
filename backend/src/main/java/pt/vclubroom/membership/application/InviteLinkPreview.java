package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;

/**
 * What a logged-in person sees on /invite/{token}. #1128: PENDING and ARCHIVED replace CLUB_NOT_ACTIVE (kept for
 * rejected clubs); a dead link (EXPIRED, USED_UP, REVOKED) says nothing about the club (H4). inviterName: the link's
 * maker while still an active member, otherwise null.
 */
public record InviteLinkPreview(UUID clubId, String clubSlug, String clubName, String state, Instant expiresAt,
                                boolean alreadyMember, String inviterName, String pictureUrl, String tagline, Long memberCount) {
}
