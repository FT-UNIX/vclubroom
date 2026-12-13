package pt.vclubroom.identity.infrastructure.security;

import java.io.Serial;
import java.util.UUID;
import org.springframework.security.core.AuthenticatedPrincipal;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Principal stored in the session after a local login. getName() = internal UUID. temporaryPassword: this session
 * logged in with a temporary password, so it may only change it (#1081); sessions stored before it read false.
 */
public record LocalPrincipal(UUID userId, String login, boolean admin, boolean temporaryPassword)
    implements AuthenticatedPrincipal, AuthenticatedUser {

    public LocalPrincipal(UUID userId, String login, boolean admin) {
        this(userId, login, admin, false);
    }

    @Serial
    private static final long serialVersionUID = 1L;

    @Override
    public String getName() {
        return userId.toString();
    }
}
