package pt.vclubroom.identity.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.audit.api.AuditTrail;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.domain.UserStatus;
import pt.vclubroom.identity.events.AccountDeleted;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * #1226 (U-93 A, DL-8): turns an account into a "Deleted account" placeholder. The row and its id stay, so the
 * messages and posts left behind keep an author; every sign-in method and personal field goes, the 42 login is freed at
 * once, and the Clubroom name (and sign-in login) stay reserved for 90 days (U-95 A), against everyone for now: U-206
 * decides whether the same person may take it back. Identity's own records of the person go too (2FA, reset links,
 * tokens, connected apps, sessions, blocks). What other modules hold is #1217's deletion flow (AccountDeleted).
 */
@Service
public class AccountDeletionService {

    public static final String PLACEHOLDER = "Deleted account";
    static final Duration NAME_RESERVED = Duration.ofDays(90);
    /** U-205 A: how long the 42 fingerprint is kept. */
    static final Duration FINGERPRINT_KEPT = Duration.ofDays(365);

    private final UserRepository users;
    private final JdbcTemplate jdbc;
    private final SessionRevocationService sessions;
    private final ErasureFingerprint fingerprints;
    private final AuditTrail audit;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    AccountDeletionService(UserRepository users, JdbcTemplate jdbc, SessionRevocationService sessions,
                           ErasureFingerprint fingerprints, AuditTrail audit, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.jdbc = jdbc;
        this.sessions = sessions;
        this.fingerprints = fingerprints;
        this.audit = audit;
        this.events = events;
        this.clock = clock;
    }

    /** An admin (or the runbook) deletes someone's account; {@code confirmName} is their Clubroom name, typed. */
    @Transactional
    public void delete(Actor admin, UUID userId, String confirmName, String reason) {
        delete(admin, userId, confirmName, reason, (Long) null);
    }

    /**
     * As the web sends it: {@code ticketNumber} as JSON, a positive whole number or its digits in a string, "T-" in
     * front or not (WQ-7: Help shows "T-142"; a fraction, a word, zero or less is TICKET_NUMBER_INVALID, as in Rust); null or absent is none. Checked after the reason.
     */
    @Transactional
    public void delete(Actor admin, UUID userId, String confirmName, String reason, tools.jackson.databind.JsonNode ticketNumber) {
        if (reason == null || reason.isBlank()) {
            throw new InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");
        }
        delete(admin, userId, confirmName, reason, ticketNumber(ticketNumber));
    }

    static Long ticketNumber(tools.jackson.databind.JsonNode node) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return null;
        }
        Long number = null;
        if (node.isIntegralNumber() && node.canConvertToLong()) {
            number = node.longValue();
        } else if (node.isString()) {
            try {
                String digits = node.stringValue().strip();
                if (digits.regionMatches(true, 0, "T-", 0, 2)) {                // WQ-7: as Help shows it, "T-142"
                    digits = digits.substring(2);
                }
                number = Long.parseLong(digits);
            } catch (NumberFormatException e) {
                number = null;
            }
        }
        if (number == null || number <= 0) {
            throw new InvalidRequestException("TICKET_NUMBER_INVALID", "Use the Help request's number, like T-142.");
        }
        return number;
    }

    /**
     * As above, with the Help request it answers (RB-2): {@code ticketNumber}, when given, goes in the audit line's
     * details next to the reason, so Admin › Audit log can say "(Help request #142)".
     */
    @Transactional
    public void delete(Actor admin, UUID userId, String confirmName, String reason, Long ticketNumber) {
        if (reason == null || reason.isBlank()) {
            throw new InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");
        }
        if (ticketNumber != null && ticketNumber <= 0) {
            throw new InvalidRequestException("TICKET_NUMBER_INVALID", "Use the Help request's number, like T-142.");
        }
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "User not found"));
        if (admin.userId().equals(userId)) {
            throw new BusinessRuleException("CANNOT_CHANGE_SELF", "Ask another admin to delete your own account.");
        }
        if (user.status() == UserStatus.DELETED) {
            throw new BusinessRuleException("ACCOUNT_DELETED", "This account was deleted.");
        }
        if (user.mergedInto() != null) {
            throw new BusinessRuleException("ACCOUNT_MERGED", "This account was merged into another one. Delete that one instead.");
        }
        if (user.isAdmin()) {                                                   // DL-4
            throw new BusinessRuleException("ACCOUNT_IS_ADMIN", "This person is an admin. Remove their admin role first.");
        }
        if (confirmName == null || !confirmName.strip().replaceFirst("^@", "").equalsIgnoreCase(user.handle())) {
            throw new InvalidRequestException("CONFIRMATION_MISMATCH", "Type " + user.handle() + " to confirm.");
        }
        Instant now = clock.instant();
        Set<String> names = new LinkedHashSet<>();
        names.add(user.handle().toLowerCase(java.util.Locale.ROOT));
        names.add(user.login().toLowerCase(java.util.Locale.ROOT));
        for (String name : names) {
            jdbc.update("""
                insert into identity.retired_handles (handle, user_id, until) values (?, ?, ?)
                on conflict (handle) do update set user_id = excluded.user_id, until = excluded.until""",
                name, userId, Timestamp.from(now.plus(NAME_RESERVED)));
        }
        if (user.ftId() != null && fingerprints.enabled()) {                    // U-205 A, U-206 A
            jdbc.update("""
                insert into identity.erased_accounts (fingerprint, handle, was_disabled, erased_at, until) values (?, ?, ?, ?, ?)
                on conflict (fingerprint) do update set handle = excluded.handle, was_disabled = excluded.was_disabled,
                    erased_at = excluded.erased_at, until = excluded.until""",
                fingerprints.of(user.ftId()), user.handle().toLowerCase(java.util.Locale.ROOT),
                user.status() == UserStatus.DISABLED, Timestamp.from(now), Timestamp.from(now.plus(FINGERPRINT_KEPT)));
        }
        String placeholderName = "deleted-" + userId.toString().replace("-", "");
        jdbc.update("""
            update identity.users set status = 'DELETED', deleted_at = ?, login = ?, handle = ?, handle_auto = false,
                handle_changed_at = null, display_name = ?, email = null, bio = null, password_hash = null,
                ft_id = null, ft_login = null, expected_ft_login = null, ft_login_override = null, show_ft_login = false,
                ft_avatar_url = null, ft_avatar_removed_url = null, ft_pool_year = null, ft_pool_month = null,
                ft_alumni = false, ft_staff = false, ft_active = null, local_label = default, label_override = null,
                avatar_url = null, avatar_source = null, avatar_media_id = null, avatar_upload_url = null, ft_campus_id = null,
                last_login_at = null,
                welcome_pending = false, password_must_change = false, updated_at = ?, version = version + 1
            where id = ?""", Timestamp.from(now), placeholderName, placeholderName, PLACEHOLDER, Timestamp.from(now), userId);
        jdbc.update("delete from identity.two_factor_recovery_codes where user_id = ?", userId);
        jdbc.update("delete from identity.two_factor where user_id = ?", userId);
        jdbc.update("delete from identity.two_factor_lockouts where user_id = ?", userId);
        jdbc.update("delete from identity.password_resets where user_id = ?", userId);
        jdbc.update("delete from identity.personal_access_tokens where user_id = ?", userId);
        jdbc.update("delete from identity.blocks where blocker_id = ? or blocked_id = ?", userId, userId);
        // The code review: apps they made go too, and with them every authorization and consent given to those apps
        // (oauth_apps, authorizations and consents follow the registered client: on delete cascade).
        jdbc.update("delete from public.oauth2_registered_client where id in (select id from identity.oauth_apps where owner_id = ?)",
            userId);
        jdbc.update("delete from public.oauth2_authorization_consent where principal_name = ?", userId.toString());
        jdbc.update("delete from public.oauth2_authorization where principal_name = ?", userId.toString());
        // The code review (privacy): every push subscription, bound to a session or not, and the calendar feed's link;
        // the profile picture's and banner's files stay public while ATTACHED, READY hands them to the orphan sweep.
        jdbc.update("delete from notification.push_subscriptions where user_id = ?", userId);
        jdbc.update("delete from calendar.feed_tokens where user_id = ?", userId);
        jdbc.update("""
            update media.media_objects set status = 'READY', attached_at = null, version = version + 1
            where owner_id = ? and purpose in ('PROFILE_PICTURE', 'PROFILE_BANNER') and status = 'ATTACHED'""", userId);
        sessions.revokeAll(userId);
        Map<String, Object> details = new java.util.LinkedHashMap<>();
        details.put("reason", reason.strip());
        if (ticketNumber != null) {
            details.put("ticketNumber", ticketNumber);                          // the Help request (RB-2)
        }
        audit.record(admin.userId(), "USER_DELETED", "USER", userId.toString(), PLACEHOLDER, details);
        events.publishEvent(new AccountDeleted(userId, admin.userId(), now));
    }

    /**
     * U-205 A: a deleted person's 42 fingerprint goes after a year, and with it what it kept; the names U-95 A reserved
     * go once they're free again.
     */
    @org.springframework.scheduling.annotation.Scheduled(fixedDelayString = "PT1H", initialDelayString = "PT7M")
    @Transactional
    public void forgetExpired() {
        Timestamp now = Timestamp.from(clock.instant());
        jdbc.update("delete from identity.erased_accounts where until < ?", now);
        jdbc.update("delete from identity.retired_handles where until < ?", now);
    }

    /** U-205 A, U-206 A: what a deleted 42 account left, while it's kept. */
    public record Erased(String handle, boolean wasDisabled) { }

    @Transactional(readOnly = true)
    public java.util.Optional<Erased> erased(long ftId) {
        if (!fingerprints.enabled()) {
            return java.util.Optional.empty();
        }
        return jdbc.query("select handle, was_disabled from identity.erased_accounts where fingerprint = ? and until > ?",
            (rs, n) -> new Erased(rs.getString("handle"), rs.getBoolean("was_disabled")),
            fingerprints.of(ftId), Timestamp.from(clock.instant())).stream().findFirst();
    }

    /**
     * U-206 A: the same person, back with 42, gets the name back while it's still reserved for them (the reservation
     * is released to them). True when it was.
     */
    @Transactional
    public boolean giveNameBack(User user, Erased erased) {
        if (erased.handle() == null) {
            return false;
        }
        int released = jdbc.update("delete from identity.retired_handles where lower(handle) = ? and until > ?",
            erased.handle(), Timestamp.from(clock.instant()));
        if (released == 0 || users.findByHandle(erased.handle()).isPresent()) {
            return false;
        }
        user.changeHandle(erased.handle(), false, clock.instant());
        return true;
    }
}
