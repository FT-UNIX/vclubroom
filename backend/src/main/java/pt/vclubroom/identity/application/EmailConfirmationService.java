package pt.vclubroom.identity.application;

import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.EmailAddressInUse;
import pt.vclubroom.identity.events.EmailConfirmationRequested;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.GoneException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.error.TooManyTriesException;

/**
 * #1338 (AE-1, AE-2): confirming an email address by a link. Links work once, for 24 hours, and only the newest one;
 * a new link needs a minute since the last, and there are at most 5 a day per account and 3 per address. An address
 * that's another account's (confirmed) is never refused: its owner is emailed instead, and the answer is the same as
 * for a link sent, so nobody can find out who has an account.
 */
@Service
public class EmailConfirmationService {

    static final Duration VALID = Duration.ofHours(24);
    static final Duration RESEND_AFTER = Duration.ofSeconds(60);
    static final int PER_ACCOUNT_A_DAY = 5;
    static final int PER_ADDRESS_A_DAY = 3;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcTemplate jdbc;
    private final UserRepository users;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final boolean mailSends;

    EmailConfirmationService(JdbcTemplate jdbc, UserRepository users, ApplicationEventPublisher events, Clock clock,
                             @Value("${app.mail.transport:smtp}") String transport) {
        this.jdbc = jdbc;
        this.users = users;
        this.events = events;
        this.clock = clock;
        this.mailSends = !"log".equals(transport);
    }

    /**
     * Sends a link to confirm `email` (already the account's address). Whether mail goes out at all on this install:
     * false only when it only logs emails; a delivery that fails later shows on Health.
     */
    @Transactional
    public boolean send(UUID userId, String email) {
        Instant now = clock.instant();
        String address = email.strip();
        List<Instant> mine = jdbc.queryForList(
            "select created_at from identity.email_confirmations where user_id = ? and created_at > ? order by created_at desc",
            Timestamp.class, userId, Timestamp.from(now.minus(Duration.ofDays(1)))).stream().map(Timestamp::toInstant).toList();
        if (!mine.isEmpty() && mine.getFirst().isAfter(now.minus(RESEND_AFTER))) {
            long wait = Duration.between(now, mine.getFirst().plus(RESEND_AFTER)).toSeconds() + 1;
            throw new TooManyTriesException("EMAIL_CONFIRMATION_TOO_SOON", "Wait a minute before sending another link.", wait);
        }
        Integer forAddress = jdbc.queryForObject(
            "select count(*) from identity.email_confirmations where lower(email) = lower(?) and created_at > ?",
            Integer.class, address, Timestamp.from(now.minus(Duration.ofDays(1))));
        if (mine.size() >= PER_ACCOUNT_A_DAY || (forAddress != null && forAddress >= PER_ADDRESS_A_DAY)) {
            throw new TooManyTriesException("EMAIL_CONFIRMATION_LIMIT", "Too many links today. Try again tomorrow.",
                Duration.ofDays(1).toSeconds());
        }
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        Instant expires = now.plus(VALID);
        jdbc.update("update identity.email_confirmations set replaced_at = ? where user_id = ? and used_at is null and replaced_at is null",
            Timestamp.from(now), userId);
        List<UUID> owners = users.findOthersWithConfirmedEmail(address, userId);
        // A taken address gets a row too (used at once, so it never confirms): it counts toward the limits like any.
        jdbc.update("""
            insert into identity.email_confirmations (id, user_id, email, token_hash, created_at, expires_at, used_at)
            values (?, ?, ?, ?, ?, ?, ?)""",
            UUID.randomUUID(), userId, address, PasswordResetService.hash(token), Timestamp.from(now), Timestamp.from(expires),
            owners.isEmpty() ? null : Timestamp.from(now));
        if (owners.isEmpty()) {
            events.publishEvent(new EmailConfirmationRequested(userId, address, token, expires));
        } else {
            events.publishEvent(new EmailAddressInUse(owners.getFirst(), now));
        }
        return mailSends;
    }

    /** Sends a link to my own address again. */
    @Transactional
    public boolean resend(UUID userId) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (user.email() == null) {
            throw new NotFoundException("EMAIL_MISSING", "Add an email address first.");
        }
        return send(userId, user.email());
    }

    /** What a link would confirm, for its page to ask first: the address, masked, and whose Clubroom name it is. */
    public record Preview(String email, String handle) { }

    /**
     * #1338 (the security finding, comment 14026): what a link would confirm, without using it, so the page confirms
     * only when the person presses Confirm (a mail scanner that opens the page uses nothing). The same answers as
     * {@link #confirm} for a link that no longer works; never writes.
     */
    @Transactional(readOnly = true)
    public Preview preview(String token) {
        if (token == null || token.isBlank()) {
            throw notFound();
        }
        record Link(UUID userId, String email, Instant expiresAt, Instant usedAt, Instant replacedAt) { }
        List<Link> found = jdbc.query("""
            select user_id, email, expires_at, used_at, replaced_at from identity.email_confirmations where token_hash = ?""",
            (rs, n) -> new Link(rs.getObject("user_id", UUID.class), rs.getString("email"),
                rs.getTimestamp("expires_at").toInstant(), instant(rs.getTimestamp("used_at")),
                instant(rs.getTimestamp("replaced_at"))),
            PasswordResetService.hash(token.strip()));
        if (found.isEmpty()) {
            throw notFound();
        }
        Link link = found.getFirst();
        if (link.usedAt() != null) {
            throw new GoneException("EMAIL_CONFIRMATION_USED", "This link was already used.");
        }
        if (link.replacedAt() != null) {
            throw new GoneException("EMAIL_CONFIRMATION_REPLACED", "A newer link was sent. Use the latest email.");
        }
        if (!link.expiresAt().isAfter(clock.instant())) {
            throw new GoneException("EMAIL_CONFIRMATION_EXPIRED", "This link has expired.");
        }
        User user = users.findById(link.userId()).orElseThrow(EmailConfirmationService::notFound);
        if (!users.findOthersWithConfirmedEmail(link.email(), user.id()).isEmpty()) {
            throw notFound();                                  // confirmed by someone else meanwhile
        }
        return new Preview(masked(link.email()), user.handle());
    }

    /**
     * Clubroom's email mask (the design lead's account-emails.md, AE): the first letter, "•••", then the full domain,
     * "a•••@student.42lisboa.com". An address without an @ shows only its first letter and the dots.
     */
    static String masked(String email) {
        int at = email.lastIndexOf('@');
        if (email.isEmpty()) {
            return "•••";
        }
        String first = new String(Character.toChars(email.codePointAt(0)));
        return first + "•••" + (at < 0 ? "" : email.substring(at));
    }

    /** Follows a link: the address it confirmed. Used, replaced or expired links are 410, unknown ones 404. */
    @Transactional
    public String confirm(String token) {
        if (token == null || token.isBlank()) {
            throw notFound();
        }
        record Link(UUID id, UUID userId, String email, Instant expiresAt, Instant usedAt, Instant replacedAt) { }
        List<Link> found = jdbc.query("""
            select id, user_id, email, expires_at, used_at, replaced_at from identity.email_confirmations
            where token_hash = ? for update""",
            (rs, n) -> new Link(rs.getObject("id", UUID.class), rs.getObject("user_id", UUID.class), rs.getString("email"),
                rs.getTimestamp("expires_at").toInstant(), instant(rs.getTimestamp("used_at")),
                instant(rs.getTimestamp("replaced_at"))),
            PasswordResetService.hash(token.strip()));
        if (found.isEmpty()) {
            throw notFound();
        }
        Link link = found.getFirst();
        Instant now = clock.instant();
        if (link.usedAt() != null) {
            throw new GoneException("EMAIL_CONFIRMATION_USED", "This link was already used.");
        }
        if (link.replacedAt() != null) {
            throw new GoneException("EMAIL_CONFIRMATION_REPLACED", "A newer link was sent. Use the latest email.");
        }
        if (!link.expiresAt().isAfter(now)) {
            throw new GoneException("EMAIL_CONFIRMATION_EXPIRED", "This link has expired.");
        }
        User user = users.findById(link.userId()).orElseThrow(EmailConfirmationService::notFound);
        if (!users.findOthersWithConfirmedEmail(link.email(), user.id()).isEmpty()) {
            throw notFound();                                  // confirmed by someone else meanwhile
        }
        jdbc.update("update identity.email_confirmations set used_at = ? where id = ?", Timestamp.from(now), link.id());
        user.confirmEmail(link.email(), now);
        return link.email();
    }

    private static Instant instant(Timestamp t) {
        return t == null ? null : t.toInstant();
    }

    private static NotFoundException notFound() {
        return new NotFoundException("EMAIL_CONFIRMATION_NOT_FOUND", "This link doesn't work.");
    }
}
