package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.api.RecentSignIn;
import pt.vclubroom.identity.application.IdentityConfirmation;

/** #1188 (SD-2): the session's last proof, as the sign-in and the confirmation keep it, for other modules. */
@Component
class RecentSignInGate implements RecentSignIn {

    private final IdentityConfirmation confirmation;

    RecentSignInGate(IdentityConfirmation confirmation) {
        this.confirmation = confirmation;
    }

    @Override
    public void require(HttpServletRequest request) {
        confirmation.requireFresh(SecondFactorSessions.lastProof(request.getSession(false)));
    }

    @Override
    public void tell(UUID userId, String action) {
        confirmation.tell(userId, action, null);
    }
}
