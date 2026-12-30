package pt.vclubroom.identity.application;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.AccessRestored;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Restore access (E37-S06), after support has checked it's really them: a one-time sign-in link to the account's
 * email, or a temporary password the person changes right after logging in. Never for admin accounts (owner decision:
 * a locked-out admin goes through the owner). The person is told either way. Both ways first end every session, personal
 * access token and app access (#1399): whoever else had the account is out before the link or the password is used.
 */
@Service
public class AccessRestoreService {

    /** What the admin gets back: the email the link went to, or the temporary password to share privately (once). */
    public record Restored(String method, String sentTo, String temporaryPassword) { }

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    private final UserRepository users;
    private final PasswordEncoder passwords;
    private final PasswordResetService links;
    private final SessionRevocationService sessions;
    private final CredentialRevocation revocation;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    AccessRestoreService(UserRepository users, PasswordEncoder passwords, PasswordResetService links, SessionRevocationService sessions,
                         CredentialRevocation revocation, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.passwords = passwords;
        this.links = links;
        this.sessions = sessions;
        this.revocation = revocation;
        this.events = events;
        this.clock = clock;
    }

    @Transactional
    public Restored restore(UUID userId, String method) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (user.mergedInto() != null) {
            throw new BusinessRuleException("ACCOUNT_MERGED", "This account was merged into another one: restore that one instead.");
        }
        if (user.status() == pt.vclubroom.identity.domain.UserStatus.DELETED) {
            throw new BusinessRuleException("ACCOUNT_DELETED", "This account was deleted.");
        }
        if (user.isAdmin()) {
            throw new ForbiddenException("ADMIN_ACCOUNT", "Restore access isn't available for admin accounts: ask the owner.");
        }
        Instant now = clock.instant();
        if ("SIGN_IN_LINK".equals(method)) {
            if (user.email() == null) {
                throw new BusinessRuleException("NO_EMAIL", "This account has no email: set a temporary password instead.");
            }
            sessions.revokeAll(userId);
            revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.RESTORED);
            String token = links.createSignInLink(userId);
            events.publishEvent(new AccessRestored(userId, method, token, now, user.passwordHash() != null));
            return new Restored(method, user.email(), null);
        }
        if (!"TEMPORARY_PASSWORD".equals(method)) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("RESTORE_METHOD", "Send a sign-in link or set a temporary password.");
        }
        StringBuilder temporary = new StringBuilder();
        for (int i = 0; i < 14; i++) {
            temporary.append(ALPHABET.charAt(RANDOM.nextInt(ALPHABET.length())));
        }
        user.temporaryPassword(passwords.encode(temporary.toString()), now);
        sessions.revokeAll(userId);
        revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.RESTORED);
        events.publishEvent(new AccessRestored(userId, method, null, now, true));   // the temporary one
        return new Restored(method, null, temporary.toString());
    }

    /** E37-S06: the person who logged in with a temporary password picks their own. */
    @Transactional
    public void replaceTemporaryPassword(UUID userId, String newPassword, LocalAccountService accounts) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (!user.passwordMustChange()) {
            throw new BusinessRuleException("NO_TEMPORARY_PASSWORD", "Change your password in Sign-in methods.");
        }
        user.changePasswordHash(accounts.encodeForSignInMethods(newPassword), clock.instant());
    }
}
