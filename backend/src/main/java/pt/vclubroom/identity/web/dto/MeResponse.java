package pt.vclubroom.identity.web.dto;

import java.util.UUID;

/**
 * Body of GET /api/me and POST /api/auth/login. twoFactorSetupRequired: an administrator without a second factor, who
 * has no administrator rights until they set one up (E23-S03); the app shows them only the setup. #1338: adminSetup is
 * the first admin's step still to do (ACCOUNT, then TWO_FACTOR; null when done or never a first admin); soleAdmin, an
 * admin who is the only enabled one; emailConfirmed, their address was confirmed by its link.
 */
public record MeResponse(UUID id, String login, String displayName, String email,
                         String avatarUrl, String provider, boolean admin, boolean twoFactorSetupRequired,
                         boolean welcomePending, String fortyTwoLogin, boolean passwordChangeRequired,
                         @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"},
                             allowableValues = {"ACCOUNT", "TWO_FACTOR"}) String adminSetup,
                         boolean soleAdmin, boolean emailConfirmed,
                         boolean updateCardDue,     // #1236 RD-5 (AN-3): made before the 1.5.0 cut-over, not dismissed
                         java.time.Instant sessionEndsAt) {   // #1610: ONLY a carried-over login's end (cut-over + 7 d)

    /** #1610: this login's end because of the update, or null (never a personal idle or absolute end). */
    public MeResponse withSessionEndsAt(java.time.Instant endsAt) {
        return new MeResponse(id, login, displayName, email, avatarUrl, provider, admin, twoFactorSetupRequired,
            welcomePending, fortyTwoLogin, passwordChangeRequired, adminSetup, soleAdmin, emailConfirmed, updateCardDue,
            endsAt);
    }
}
