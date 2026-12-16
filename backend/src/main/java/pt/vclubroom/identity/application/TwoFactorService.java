package pt.vclubroom.identity.application;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalLong;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.RecoveryCode;
import pt.vclubroom.identity.domain.Totp;
import pt.vclubroom.identity.domain.TwoFactor;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.TwoFactorLockedOutRepeatedly;
import pt.vclubroom.identity.events.TwoFactorReset;
import pt.vclubroom.identity.persistence.RecoveryCodeRepository;
import pt.vclubroom.identity.persistence.TwoFactorRepository;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * The second factor (E23): an authenticator app, set up from Settings › Security and confirmed with a first code, and
 * 10 single-use recovery codes. Every check of a code goes through check(), which counts wrong codes: after 5 in a
 * row, codes aren't checked for 15 minutes.
 */
@Service
public class TwoFactorService {

    private final PasswordCheck passwordCheck;

    private static final Logger log = LoggerFactory.getLogger(TwoFactorService.class);
    static final String ISSUER = "Clubroom";   // new setups only: existing authenticator entries keep their name

    private final TwoFactorRepository twoFactors;
    private final RecoveryCodeRepository recoveryCodes;
    private final UserRepository users;
    private final TwoFactorCipher cipher;
    private final ApplicationEventPublisher events;
    private final PasswordEncoder passwords;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final SessionRevocationService sessions;

    /** Lockouts of one account within REPEATED_WINDOW that tell admins (#376). */
    static final int REPEATED_LOCKOUTS = 3;
    static final Duration REPEATED_WINDOW = Duration.ofHours(24);

    /** How recent a Login with 42 must be to start a setup without a password (accounts that have none). */
    static final Duration FRESH_SIGN_IN = Duration.ofMinutes(10);

    TwoFactorService(TwoFactorRepository twoFactors, RecoveryCodeRepository recoveryCodes, UserRepository users,
                     TwoFactorCipher cipher, ApplicationEventPublisher events, PasswordEncoder passwords, JdbcTemplate jdbc,
                     Clock clock, PasswordCheck passwordCheck, SessionRevocationService sessions) {
        this.sessions = sessions;
        this.passwordCheck = passwordCheck;
        this.twoFactors = twoFactors;
        this.recoveryCodes = recoveryCodes;
        this.users = users;
        this.cipher = cipher;
        this.events = events;
        this.passwords = passwords;
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public TwoFactorStatus status(UUID userId) {
        return twoFactors.findById(userId).filter(TwoFactor::isOn)
            .map(t -> new TwoFactorStatus(cipher.available(), true, t.confirmedAt(), recoveryCodes.countUnused(userId)))
            .orElse(new TwoFactorStatus(cipher.available(), false, null, 0));
    }

    /** True when signing in needs a code (E23-S02). */
    @Transactional(readOnly = true)
    public boolean isOn(UUID userId) {
        return twoFactors.findById(userId).map(TwoFactor::isOn).orElse(false);
    }

    /**
     * Starting a setup from the app (#376): someone at an open browser mustn't switch on their own authenticator and
     * lock the owner out. An account with a password confirms it; one without (Login with 42) needs a sign-in from the
     * last FRESH_SIGN_IN.
     */
    @Transactional
    public TwoFactorSetup startWithProof(UUID userId, String password, Instant signedInAt) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (user.passwordHash() != null) {
            passwordCheck.check(user, password);                    // #1331: counts toward the throttle
        } else if (signedInAt == null || signedInAt.isBefore(clock.instant().minus(FRESH_SIGN_IN))) {
            throw new ForbiddenException("SIGN_IN_AGAIN", "Sign in again to set up two-factor sign-in: it needs a sign-in from the last 10 minutes.");
        }
        return start(userId);
    }

    /** A new secret, not on until confirm() gets a code from the app. Starting again replaces an unconfirmed one. */
    @Transactional
    public TwoFactorSetup start(UUID userId) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        Instant now = clock.instant();
        byte[] secret = Totp.newSecret();
        byte[] sealed = cipher.encrypt(userId, secret);                         // TWO_FACTOR_UNAVAILABLE without a key
        twoFactors.findForUpdate(userId).ifPresentOrElse(t -> {
            if (t.isOn()) {
                throw new ConflictException("TWO_FACTOR_ALREADY_ON", "Two-factor sign-in is already on.");
            }
            t.restart(sealed, now);
        }, () -> twoFactors.save(TwoFactor.start(userId, sealed, now)));
        String base32 = Totp.base32(secret);
        return new TwoFactorSetup(otpauthUri(user.login(), base32), base32);
    }

    /** The first code from the app turns it on. The recovery codes are in the result, and nowhere else. */
    @Transactional(noRollbackFor = WrongCode.class)    // the wrong-code count must be kept
    public List<String> confirm(UUID userId, String code) {
        TwoFactor t = twoFactors.findForUpdate(userId).filter(f -> !f.isOn())
            .orElseThrow(() -> new ConflictException("TWO_FACTOR_NOT_STARTED", "Start the setup again: scan the new QR code."));
        checkAppCode(t, code);
        log.info("Two-factor sign-in turned on for user {}", userId);
        users.findById(userId).ifPresent(User::twoFactorSetUp);     // #1338: the first admin's setup is done
        return newRecoveryCodes(userId);
    }

    /** A new set of recovery codes, after a code from the app or a recovery code (#957); the old ones stop working. */
    @Transactional(noRollbackFor = WrongCode.class)    // the wrong-code count must be kept
    public List<String> regenerateRecoveryCodes(UUID userId, String code) {
        checkAppOrRecoveryCode(requireOn(userId), code);
        return newRecoveryCodes(userId);
    }

    /**
     * Turns it off, after a code from the app or a recovery code: with the phone lost, a recovery code is all there is
     * (#957). Never for administrators (E23-S03): another one resets it.
     */
    @Transactional(noRollbackFor = WrongCode.class)    // the wrong-code count must be kept
    public void turnOff(UUID userId, String code) {
        if (cipher.requiredForAdmins() && users.findById(userId).map(User::isAdmin).orElse(false)) {
            throw new ForbiddenException("TWO_FACTOR_REQUIRED_FOR_ADMINS",
                "Admins must keep two-factor login on. Another admin can reset it if you lose your phone.");
        }
        TwoFactor t = requireOn(userId);
        checkAppOrRecoveryCode(t, code);
        recoveryCodes.deleteAllOf(userId);
        twoFactors.delete(t);
        log.info("Two-factor sign-in turned off for user {}", userId);
    }

    /**
     * Another administrator turns someone's second factor off, after a lost phone (E23-S03): never their own. The
     * person is told in the app and by email; the server log keeps who did it.
     */
    @Transactional
    public void resetByAdmin(Actor admin, UUID userId) {
        if (admin.userId().equals(userId)) {
            throw new ForbiddenException("CANNOT_RESET_OWN_TWO_FACTOR", "Only Clubroom's owner can reset your two-factor login.");
        }
        users.findById(userId).filter(User::isAdmin).ifPresent(other -> {      // #1525 (owner, A): never another admin's
            throw new ForbiddenException("ADMIN_ACCOUNT",
                other.displayName() + " is an admin, so their two-factor login can only be reset by Clubroom's owner.");
        });
        TwoFactor t = requireOn(userId);
        recoveryCodes.deleteAllOf(userId);
        twoFactors.delete(t);
        sessions.revokeAll(userId);                 // #1114: whoever holds a session signed in with the old factor;
                                                    // tokens and apps stay (they never used it)
        log.warn("Two-factor sign-in of user {} reset by administrator {}", userId, admin.userId());
        events.publishEvent(new TwoFactorReset(userId, admin.userId(), clock.instant()));
    }

    /** True for an administrator without a confirmed second factor: no administrator rights until they set it up. */
    @Transactional(readOnly = true)
    public boolean adminNeedsSetup(UUID userId) {
        return cipher.requiredForAdmins() && users.findById(userId).map(User::isAdmin).orElse(false) && !isOn(userId);
    }

    /** #1188 (SD-2): a code from the app or a recovery code, to confirm it's still them before something sensitive. */
    @Transactional(noRollbackFor = WrongCode.class)    // the wrong-code count must be kept
    public void confirmIdentity(UUID userId, String code) {
        checkAppOrRecoveryCode(requireOn(userId), code);
    }

    /**
     * #1458 (account merge): the merged-in account's second factor goes to the account that stays. Its secret is sealed
     * to the account it belongs to (TwoFactorCipher's associated data), so it's opened with the old id and sealed with
     * the new one; when it was confirmed and the last step used stay, wrong-code counts and locks start over.
     */
    void moveTo(UUID from, UUID into) {
        byte[] stored = jdbc.queryForObject("select secret from identity.two_factor where user_id = ?", byte[].class, from);
        byte[] resealed = cipher.encrypt(into, cipher.decrypt(from, stored));
        jdbc.update("""
            update identity.two_factor set user_id = ?, secret = ?, failed_attempts = 0, locked_until = null
            where user_id = ?""", into, resealed, from);
    }

    /** A code from the app, or else a recovery code (used up by this): E23-S02's second step. */
    @Transactional(noRollbackFor = WrongCode.class)    // the wrong-code count must be kept
    public void verify(UUID userId, String appCode, String recoveryCode) {
        TwoFactor t = requireOn(userId);
        if (recoveryCode != null && !recoveryCode.isBlank()) {
            useRecoveryCode(t, recoveryCode);
            return;
        }
        checkAppCode(t, appCode);
    }

    /**
     * One field for either (#957): six digits are a code from the app, anything else a recovery code. They can't be
     * mistaken for each other: a recovery code is longer, and has letters as a rule.
     */
    private void checkAppOrRecoveryCode(TwoFactor t, String code) {
        if (code != null && code.replaceAll("\\s", "").matches("\\d{6}")) checkAppCode(t, code);
        else useRecoveryCode(t, code);
    }

    /** An unused recovery code, used up by this; a wrong one counts as a wrong code, as the app's do. */
    private void useRecoveryCode(TwoFactor t, String code) {
        ensureNotLocked(t);
        var match = recoveryCodes.findUnused(t.userId(), RecoveryCode.hash(code));
        if (match.isEmpty()) {
            wrong(t, "TWO_FACTOR_RECOVERY_CODE_WRONG", "That recovery code isn't right, or was already used.");
        }
        match.get().use(clock.instant());
        t.acceptRecoveryCode();
    }

    private void checkAppCode(TwoFactor t, String code) {
        ensureNotLocked(t);
        Instant now = clock.instant();
        OptionalLong step = Totp.matchingStep(cipher.decrypt(t.userId(), t.secret()), code, now, t.lastUsedStep());
        if (step.isEmpty()) {
            wrong(t, "TWO_FACTOR_CODE_WRONG", "That code isn't right. Check the time on your phone, or wait for the next code.");
        }
        t.accept(step.getAsLong(), now);
    }

    /** Counts the wrong code, then refuses: the methods that check codes commit despite WrongCode. */
    private void wrong(TwoFactor t, String errorCode, String message) {
        log.info("Wrong two-factor code for user {} ({})", t.userId(), errorCode);
        Instant now = clock.instant();
        if (t.reject(now)) {
            log.warn("Two-factor code checks locked for user {} after {} wrong codes", t.userId(), TwoFactor.MAX_FAILED_ATTEMPTS);
            jdbc.update("insert into identity.two_factor_lockouts (user_id, locked_at) values (?, ?)", t.userId(), java.sql.Timestamp.from(now));
            Integer lockouts = jdbc.queryForObject("select count(*) from identity.two_factor_lockouts where user_id = ? and locked_at > ?",
                Integer.class, t.userId(), java.sql.Timestamp.from(now.minus(REPEATED_WINDOW)));
            if (lockouts != null && lockouts == REPEATED_LOCKOUTS) {                // once per run of lockouts
                events.publishEvent(new TwoFactorLockedOutRepeatedly(t.userId(), lockouts, now));
            }
        }
        throw new WrongCode(errorCode, message);
    }

    private void ensureNotLocked(TwoFactor t) {
        Instant now = clock.instant();
        if (t.lockedAt(now)) {
            long minutes = Math.max(1, Duration.between(now, t.lockedUntil()).toSeconds() / 60 + 1);
            throw new BusinessRuleException("TWO_FACTOR_LOCKED",
                "Too many wrong codes. Try again in " + minutes + (minutes == 1 ? " minute." : " minutes."));
        }
    }

    private TwoFactor requireOn(UUID userId) {
        return twoFactors.findForUpdate(userId).filter(TwoFactor::isOn)
            .orElseThrow(() -> new ConflictException("TWO_FACTOR_NOT_ON", "Two-factor sign-in isn't on."));
    }

    private List<String> newRecoveryCodes(UUID userId) {
        recoveryCodes.deleteAllOf(userId);
        Instant now = clock.instant();
        List<String> raw = new ArrayList<>();
        for (int i = 0; i < RecoveryCode.PER_SET; i++) {
            String code = RecoveryCode.newCode();
            raw.add(code);
            recoveryCodes.save(RecoveryCode.of(userId, code, now));
        }
        return raw;
    }

    static String otpauthUri(String login, String base32Secret) {
        String issuer = URLEncoder.encode(ISSUER, StandardCharsets.UTF_8).replace("+", "%20");
        String account = URLEncoder.encode(login, StandardCharsets.UTF_8).replace("+", "%20");
        return "otpauth://totp/" + issuer + ":" + account + "?secret=" + base32Secret + "&issuer=" + issuer
            + "&algorithm=SHA1&digits=" + Totp.DIGITS + "&period=" + Totp.PERIOD_SECONDS;
    }

    /** A wrong code: 400, without rolling back the transaction, so the wrong-code count is kept. */
    static class WrongCode extends InvalidRequestException {
        WrongCode(String code, String message) {
            super(code, message);
        }
    }
}
