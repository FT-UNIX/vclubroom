package pt.vclubroom.identity.application;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * #1188 (SD-2, DE-1): "is this still you?" before something sensitive on a session that may be someone else's (a cluster
 * iMac left logged in). A sign-in or a confirmation within the last 10 minutes answers it; otherwise the person proves
 * it with their password or a two-factor code.
 */
@Service
public class IdentityConfirmation {

    public static final Duration FRESH = Duration.ofMinutes(10);

    private final UserRepository users;
    private final PasswordEncoder passwords;
    private final TwoFactorService twoFactor;
    private final Clock clock;
    private final org.springframework.context.ApplicationEventPublisher events;

    IdentityConfirmation(UserRepository users, PasswordEncoder passwords, TwoFactorService twoFactor, Clock clock,
                         org.springframework.context.ApplicationEventPublisher events) {
        this.events = events;
        this.users = users;
        this.passwords = passwords;
        this.twoFactor = twoFactor;
        this.clock = clock;
    }

    /** SIGN_IN_AGAIN unless the latest proof (sign-in or confirmation) is under 10 minutes old. */
    public void requireFresh(Instant lastProof) {
        if (lastProof == null || lastProof.isBefore(clock.instant().minus(FRESH))) {
            throw new ForbiddenException("SIGN_IN_AGAIN", "Confirm it's you first: enter your password or a two-factor code.");
        }
    }

    /** The security notice for something sensitive done from a session (SecurityActionTaken), after it commits. */
    @org.springframework.transaction.annotation.Transactional
    public void tell(UUID userId, String action, String name) {
        boolean hasPassword = users.findById(userId).map(u -> u.passwordHash() != null).orElse(false);
        events.publishEvent(new pt.vclubroom.identity.events.SecurityActionTaken(userId, action, name, clock.instant(), hasPassword));
    }

    /**
     * F369-6 (SD-2b): the same proof a login takes. With two-factor login on: the password (or, for an account without
     * one, a 42 login from the last 10 minutes) and a code. Off: the password. An account with neither a password nor
     * two-factor login can only log in with 42 again (PROOF_REQUIRED), which makes the session fresh by itself.
     *
     * @param fortyTwoAt when this session logged in with 42, or null when it didn't
     */
    public void confirm(UUID userId, String password, String code, Instant fortyTwoAt) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "User not found"));
        boolean hasPassword = user.passwordHash() != null;
        boolean twoFactorOn = twoFactor.isOn(userId);
        boolean first;
        if (hasPassword) {
            if (password == null || password.isEmpty()) {
                throw proofRequired(twoFactorOn ? "Enter your password and a two-factor code." : "Enter your password.");
            }
            checkPassword(user, password);
            first = true;
        } else {
            first = fortyTwoAt != null && !fortyTwoAt.isBefore(clock.instant().minus(FRESH));
        }
        if (!twoFactorOn || !first) {
            if (first) {
                return;
            }
            throw proofRequired(twoFactorOn
                ? "Log in with 42 again, then enter a two-factor code." : "Log in with 42 again to confirm it's you.");
        }
        if (code == null || code.isBlank()) {
            throw proofRequired(hasPassword ? "Enter a two-factor code too." : "Enter a two-factor code.");
        }
        twoFactor.confirmIdentity(userId, code);                           // CODE_WRONG, counted like a login's
    }

    private static InvalidRequestException proofRequired(String detail) {
        return new InvalidRequestException("PROOF_REQUIRED", detail);
    }

    /** #1331 (F369-7) makes a wrong one count toward the per-username throttle. */
    private void checkPassword(User user, String password) {
        if (!passwords.matches(password, user.passwordHash())) {
            throw new InvalidRequestException("PASSWORD_WRONG", "That password isn't right.");
        }
    }
}
