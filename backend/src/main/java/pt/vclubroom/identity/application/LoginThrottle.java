package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.HexFormat;
import java.util.Locale;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.LoginPaused;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * #1165 (AW-3, AS-1): the login form's per-account limit, on top of nginx's per-address one. Wrong passwords count
 * with {@link PasswordCheck}'s: ten in 15 minutes pause password logins for 15 minutes from the tenth, and tries during
 * the pause are refused before any password check and don't extend it. A name that's an account with a password counts
 * under its id (Settings' checks share it); any other name under the hash of its normalized form, so a paused name
 * answers the same whether or not it's an account, and Redis never holds the names people typed. Forgot password and
 * Log in with 42 aren't touched. The account's owner hears once per pause.
 */
@Component
public class LoginThrottle {

    private final PasswordCheck check;
    private final UserRepository users;
    private final TwoFactorService twoFactor;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final org.springframework.transaction.support.TransactionTemplate tx;

    LoginThrottle(PasswordCheck check, UserRepository users, TwoFactorService twoFactor, ApplicationEventPublisher events,
                  Clock clock, org.springframework.transaction.support.TransactionTemplate tx) {
        this.tx = tx;
        this.check = check;
        this.users = users;
        this.twoFactor = twoFactor;
        this.events = events;
        this.clock = clock;
    }

    /**
     * A login attempt's keys: the typed name's own ("name:" and its normalised hash), and the account's id when the name
     * is one (by login or handle). Tries count on the account, shared with Settings; a pause is answered only by the
     * typed name's key (the code review on #1165), so pausing one name and trying another never shows they're one account.
     */
    public record Subject(String name, String account) {
        String counted() { return account != null ? account : name; }
    }

    /** This name's keys. */
    public Subject subject(String username) {
        String name = normalized(username);
        return new Subject(nameSubject(username), users.findLocalByLogin(name).map(u -> u.id().toString()).orElse(null));
    }

    /** The typed name as the throttle keys it: stripped, lower-cased. */
    static String normalized(String username) {
        return username == null ? "" : username.strip().toLowerCase(Locale.ROOT);
    }

    /** #597 C2: the typed name's key, as the Rust backend writes it too (backend-rs/contracts/login-names.json). */
    static String nameSubject(String username) {
        return "name:" + sha256(normalized(username));
    }

    /** PASSWORD_PAUSED (429) while this typed name is paused, before the password is looked at. */
    public void requireNotPaused(Subject subject) {
        check.requireNotPaused(subject.name());
    }

    /**
     * A wrong password (or no such account); the tenth pauses the typed name and the account (so Settings' checks wait
     * too), and an account's owner is told.
     */
    public void wrong(Subject subject) {
        boolean reached = check.wrong(subject.counted());
        if (reached && subject.account() != null) {
            check.pause(subject.name());                                 // whichever name reached it, every time
        }
        if (reached && subject.account() != null) {
            java.util.UUID owner = java.util.UUID.fromString(subject.account());
            LoginPaused paused = new LoginPaused(owner, twoFactor.isOn(owner), clock.instant());
            // the login runs outside any transaction, and module listeners hear only committed events (as FortyTwoAppCheck)
            tx.executeWithoutResult(status -> events.publishEvent(paused));
        }
    }

    public void right(Subject subject) {
        check.right(subject.counted());
    }

    private static String sha256(String name) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(name.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
