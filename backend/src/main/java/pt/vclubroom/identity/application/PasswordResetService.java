package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.PasswordResetRequested;
import pt.vclubroom.identity.events.SignInMethodChanged;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.InvalidRequestException;

/**
 * "Forgot password?" (E37-S03): a one-time link by email, valid 30 minutes, for any active account with a password and
 * an email (42-linked ones too). The answer never says whether an account exists. One link per two minutes, 3 an hour
 * and 6 a day for an account from one address (#1238, #1546: so someone else naming the account can't use up the
 * person's own), and at most 20 a day for the account from anywhere, against mail bombing; on top of the per-address
 * rate limit. Using one sets the new password, ends every session, personal access token and app access (#1399) and the
 * other links, and sends a confirmation.
 */
@Service
public class PasswordResetService {

    static final Duration VALID = Duration.ofMinutes(30);
    static final Duration ONE_PER = Duration.ofMinutes(2);
    static final int PER_HOUR = 3;
    static final int PER_DAY = 6;
    /** #1546: the account's ceiling from every address together. */
    static final int ACCOUNT_PER_DAY = 20;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final UserRepository users;
    private final JdbcTemplate jdbc;
    private final LocalAccountService accounts;
    private final SessionRevocationService sessions;
    private final CredentialRevocation revocation;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    PasswordResetService(UserRepository users, JdbcTemplate jdbc, LocalAccountService accounts, SessionRevocationService sessions,
                         CredentialRevocation revocation, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.jdbc = jdbc;
        this.accounts = accounts;
        this.sessions = sessions;
        this.revocation = revocation;
        this.events = events;
        this.clock = clock;
    }

    /**
     * By login or by email; does nothing (silently) when no account can receive a link. {@code from}: the requesting
     * address's keyed hash ({@code AddressHasher}), which the caps count by.
     */
    @Transactional
    public void request(String loginOrEmail, String from) {
        if (loginOrEmail == null || loginOrEmail.isBlank()) {
            return;
        }
        String key = loginOrEmail.strip();
        List<User> candidates = key.contains("@") ? users.findByEmailIgnoreCase(key)
            : users.findByLoginIgnoreCase(key).map(List::of).orElse(List.of());
        Instant now = clock.instant();
        for (User user : candidates) {
            if (!user.isActive() || user.passwordHash() == null || user.email() == null) {
                continue;
            }
            if (tooMany(user.id(), from, now)) {
                continue;                                               // the same answer either way (R8F-3)
            }
            byte[] raw = new byte[32];
            RANDOM.nextBytes(raw);
            String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
            Instant expires = now.plus(VALID);
            jdbc.update("""
                insert into identity.password_resets (token_hash, user_id, created_at, expires_at, requested_from)
                values (?, ?, ?, ?, ?)""", hash(token), user.id(), Timestamp.from(now), Timestamp.from(expires), from);
            events.publishEvent(new PasswordResetRequested(user.id(), token, expires));
        }
    }

    /** #1238 (PF-12), #1546: one link per two minutes, 3 an hour and 6 a day per account and address; 20 a day per account. */
    private boolean tooMany(UUID userId, String from, Instant now) {
        Map<String, Object> counts = jdbc.queryForMap("""
            select count(*) filter (where mine and created_at > ?) as spaced, count(*) filter (where mine and created_at > ?) as hour,
                   count(*) filter (where mine) as day, count(*) as everywhere
            from (select created_at, requested_from is not distinct from ? as mine from identity.password_resets
                  where user_id = ? and purpose = 'RESET' and created_at > ?) r""",
            Timestamp.from(now.minus(ONE_PER)), Timestamp.from(now.minus(Duration.ofHours(1))), from, userId,
            Timestamp.from(now.minus(Duration.ofDays(1))));
        return ((Number) counts.get("spaced")).intValue() > 0 || ((Number) counts.get("hour")).intValue() >= PER_HOUR
            || ((Number) counts.get("day")).intValue() >= PER_DAY || ((Number) counts.get("everywhere")).intValue() >= ACCOUNT_PER_DAY;
    }

    /** Sets the new password with a link's token; RESET_LINK_INVALID when it's unknown, used or expired. */
    @Transactional
    public void reset(String token, String newPassword) {
        Instant now = clock.instant();
        List<UUID> found = token == null ? List.of() : jdbc.queryForList("""
            update identity.password_resets set used_at = ? where token_hash = ? and used_at is null and expires_at > ? and purpose = 'RESET'
            returning user_id""", UUID.class, Timestamp.from(now), hash(token), Timestamp.from(now));
        if (found.isEmpty()) {
            throw new InvalidRequestException("RESET_LINK_INVALID", "This link has expired or was already used. Ask for a new one.");
        }
        UUID userId = found.getFirst();
        User user = users.findById(userId).filter(User::isActive)
            .orElseThrow(() -> new InvalidRequestException("RESET_LINK_INVALID", "This link has expired or was already used. Ask for a new one."));
        user.changePasswordHash(accounts.encodeForSignInMethods(newPassword), now);         // WEAK_PASSWORD, PASSWORD_TOO_LONG
        jdbc.update("update identity.password_resets set used_at = ? where user_id = ? and used_at is null", Timestamp.from(now), userId);
        sessions.revokeAll(userId);
        revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.RESET);    // #1399
        events.publishEvent(new SignInMethodChanged(userId, "PASSWORD_CHANGED", user.ftLogin(), now));
    }

    /** E37-S06: a one-time sign-in link for an admin's "Restore access"; returns the token for the email. */
    @Transactional
    public String createSignInLink(UUID userId) {
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        Instant now = clock.instant();
        jdbc.update("insert into identity.password_resets (token_hash, user_id, created_at, expires_at, purpose) values (?, ?, ?, ?, 'SIGN_IN')",
            hash(token), userId, Timestamp.from(now), Timestamp.from(now.plus(VALID)));
        return token;
    }

    /**
     * E37-S06: uses a sign-in link once; empty when unknown, used or expired. Tokens and app access made since the
     * restore end too (#1399, DE-1 "You logged in with a one-time login link").
     */
    @Transactional
    /** #1221: whose link this is, without using it up (mail scanners open links). */
    public java.util.Optional<UUID> peekSignInLink(String token) {
        Instant now = clock.instant();
        return token == null ? java.util.Optional.empty() : jdbc.queryForList("""
            select user_id from identity.password_resets
            where token_hash = ? and used_at is null and expires_at > ? and purpose = 'SIGN_IN'""",
            UUID.class, hash(token), Timestamp.from(now)).stream().findFirst();
    }

    public java.util.Optional<UUID> useSignInLink(String token) {
        Instant now = clock.instant();
        java.util.Optional<UUID> used = token == null ? java.util.Optional.empty() : jdbc.queryForList("""
            update identity.password_resets set used_at = ? where token_hash = ? and used_at is null and expires_at > ? and purpose = 'SIGN_IN'
            returning user_id""", UUID.class, Timestamp.from(now), hash(token), Timestamp.from(now)).stream().findFirst();
        used.ifPresent(userId -> {
            sessions.revokeAll(userId);             // #411: every other session ends before the link's own one starts
            revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.LOGIN_LINK);
        });
        return used;
    }

    static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
