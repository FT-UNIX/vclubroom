package pt.vclubroom.identity.web.dto;

import java.util.UUID;

/**
 * Body of GET /api/me and POST /api/auth/login. twoFactorSetupRequired: an administrator without a second factor, who
 * has no administrator rights until they set one up (E23-S03); the app shows them only the setup.
 */
public record MeResponse(UUID id, String login, String displayName, String email,
                         String avatarUrl, String provider, boolean admin, boolean twoFactorSetupRequired,
                         boolean welcomePending, String fortyTwoLogin, boolean passwordChangeRequired,
                         boolean updateCardDue) {   // #1236 RD-5 (AN-3): made before the 1.5.0 cut-over, not dismissed
}
