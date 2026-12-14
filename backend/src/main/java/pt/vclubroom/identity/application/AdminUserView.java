package pt.vclubroom.identity.application;

import java.time.Instant;
import java.util.UUID;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.AuthProvider;
import pt.vclubroom.identity.domain.UserStatus;

/**
 * A user as the admin console lists them. onlyAdmin (#1525, AC-10): the only active admin, whom Remove admin and
 * Disable would refuse (LAST_ADMIN), so the console can say so before anyone presses.
 */
public record AdminUserView(UUID id, String login, String displayName, String email, AuthProvider provider,
                            PlatformRole role, UserStatus status, Instant createdAt, Instant lastLoginAt,
                            boolean twoFactorEnabled, String fortyTwoLogin, String expectedFortyTwoLogin,
                            pt.vclubroom.identity.api.AccountLabel label, String labelOverride, String handle,
                            String fortyTwoLoginVisibility, String mergedIntoHandle, boolean onlyAdmin,
                            boolean disabledAsAdmin) {   // #1251 (AF-10): disabled while an admin; false again after Enable
}
