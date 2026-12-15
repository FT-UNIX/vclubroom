package pt.vclubroom.identity.application;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.SignInMethodChanged;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * How someone signs in (E37-S01): 42 and a password, on the same account. Every change needs proof that it's really
 * them (the password when the account has one, otherwise a sign-in from the last 10 minutes), never removes the last
 * way to sign in, and sends a security alert (SignInMethodChanged).
 */
@Service
public class SignInMethodsService {

    static final Duration FRESH_SIGN_IN = Duration.ofMinutes(10);

    /** What the Sign-in methods card shows. */
    public record SignInMethods(boolean fortyTwoLinked, String fortyTwoLogin, boolean passwordSet, boolean canUnlinkFortyTwo,
                                boolean canRemovePassword) { }

    private final UserRepository users;
    private final PasswordEncoder passwords;
    private final LocalAccountService accounts;
    private final SessionRevocationService sessions;
    private final CredentialRevocation revocation;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    private final PasswordCheck passwordCheck;

    private final ClubroomNameService names;

    SignInMethodsService(UserRepository users, PasswordEncoder passwords, LocalAccountService accounts,
                         SessionRevocationService sessions, CredentialRevocation revocation, ApplicationEventPublisher events,
                         Clock clock, PasswordCheck passwordCheck, ClubroomNameService names) {
        this.names = names;
        this.passwordCheck = passwordCheck;
        this.users = users;
        this.passwords = passwords;
        this.accounts = accounts;
        this.sessions = sessions;
        this.revocation = revocation;
        this.events = events;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public SignInMethods of(UUID userId) {
        return view(load(userId));
    }

    /** Before the round trip to 42: proof now, as the link itself happens on the way back. */
    @Transactional(readOnly = true)
    public void checkCanLink(UUID userId, String password, Instant signedInAt) {
        User user = load(userId);
        if (user.fortyTwoLinked()) {
            throw new ConflictException("FORTY_TWO_ALREADY_LINKED", "This account is already linked to 42.");
        }
        prove(user, password, signedInAt);
    }

    /**
     * The way back from 42 with a link intent: links that 42 account here, unless it already belongs to another
     * account, which is never named.
     */
    @Transactional
    public ProvisionedUser completeLink(UUID userId, FortyTwoProfile profile) {
        User user = load(userId);
        users.findByFtId(profile.ftId()).filter(other -> !other.id().equals(userId)).ifPresent(other -> {
            throw new ConflictException("FORTY_TWO_LINKED_ELSEWHERE",
                "This 42 login is linked to another Clubroom account. Log in to that account, or ask an admin to merge them.");
        });
        Instant now = clock.instant();
        if (!user.fortyTwoLinked()) {
            user.linkFortyTwo(profile, now);
            names.fortyTwoLinked(user, false);                                 // #1172: its login is freed for it
            events.publishEvent(new SignInMethodChanged(userId, "FORTY_TWO_LINKED", profile.login(), now));
        }
        return new ProvisionedUser(user.id(), user.login(), user.isAdmin(), user.isActive());
    }

    @Transactional
    public SignInMethods unlinkFortyTwo(UUID userId, String password, Instant signedInAt) {
        User user = load(userId);
        if (!user.fortyTwoLinked()) {
            throw new ConflictException("FORTY_TWO_NOT_LINKED", "This account isn't linked to 42.");
        }
        prove(user, password, signedInAt);
        String was = user.ftLogin();
        Instant now = clock.instant();
        user.unlinkFortyTwo(now);                                           // LAST_SIGN_IN_METHOD
        events.publishEvent(new SignInMethodChanged(userId, "FORTY_TWO_UNLINKED", was, now));
        return view(user);
    }

    /**
     * Sets a first password (proof: a recent sign-in) or changes it (proof: the current one). Other browsers are logged
     * out on a change, and on a first password unless logOutOthers is false (#1188, SD-1: on by default, since a
     * forgotten session on a shared computer could otherwise go on); this one stays. With {@code removeAccess} (#1399,
     * DE-1b) a change also ends their tokens and app access.
     */
    @Transactional
    public SignInMethods setPassword(UUID userId, String currentPassword, String newPassword, Instant signedInAt, String keptSessionId,
                                     boolean logOutOthers, boolean removeAccess) {
        User user = load(userId);
        boolean first = user.passwordHash() == null;
        prove(user, currentPassword, signedInAt);
        Instant now = clock.instant();
        user.changePasswordHash(accounts.encodeForSignInMethods(newPassword), now);   // WEAK_PASSWORD, PASSWORD_TOO_LONG
        CredentialRevocation.Kept kept = CredentialRevocation.Kept.NOTHING;
        if (!first || logOutOthers) {
            sessions.revokeAllExcept(userId, keptSessionId);
        }
        if (!first) {
            kept = removeAccess ? CredentialRevocation.Kept.NOTHING : revocation.kept(userId);
            if (removeAccess) {
                revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.CHANGED);
            }
        }
        events.publishEvent(new SignInMethodChanged(userId, first ? "PASSWORD_SET" : "PASSWORD_CHANGED", user.ftLogin(), now, kept.tokens(),
            kept.apps(), kept.calendarLink()));
        return view(user);
    }

    @Transactional
    public SignInMethods removePassword(UUID userId, String password, Instant signedInAt) {
        User user = load(userId);
        prove(user, password, signedInAt);
        Instant now = clock.instant();
        user.removePassword(now);                                           // LAST_SIGN_IN_METHOD
        events.publishEvent(new SignInMethodChanged(userId, "PASSWORD_REMOVED", user.ftLogin(), now));
        return view(user);
    }

    private void prove(User user, String password, Instant signedInAt) {
        if (user.passwordHash() != null) {
            passwordCheck.check(user, password);                    // #1331: counts toward the throttle
        } else if (signedInAt == null || signedInAt.isBefore(clock.instant().minus(FRESH_SIGN_IN))) {
            throw new ForbiddenException("SIGN_IN_AGAIN", "Sign in again first: this needs a sign-in from the last 10 minutes.");
        }
    }

    private User load(UUID userId) {
        return users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }

    private static SignInMethods view(User user) {
        boolean linked = user.fortyTwoLinked();
        boolean password = user.passwordHash() != null;
        return new SignInMethods(linked, user.ftLogin(), password, linked && password, linked && password);
    }
}
