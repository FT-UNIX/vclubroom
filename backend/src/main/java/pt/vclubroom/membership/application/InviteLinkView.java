package pt.vclubroom.membership.application;

import java.time.Instant;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.domain.InviteLink;

/**
 * One of a club's invite links, for the people who manage them (E07-S05). The token itself is never listed.
 * turnedOffByClubroomAt (#1486): when Clubroom turned it off to be safe ("Turned off by Clubroom on 14 Dec, to be
 * safe."), else null.
 */
public record InviteLinkView(UUID id, UserSummary createdBy, Instant createdAt, Instant expiresAt, Integer maxUses,
                             int uses, InviteLink.State state, Instant turnedOffByClubroomAt) {
}
