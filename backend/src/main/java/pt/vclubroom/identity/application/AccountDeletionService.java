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

    private final UserRepository users;
    private final JdbcTemplate jdbc;
    private final SessionRevocationService sessions;
    private final AuthorizedAppService authorizedApps;
    private final AuditTrail audit;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    AccountDeletionService(UserRepository users, JdbcTemplate jdbc, SessionRevocationService sessions,
                           AuthorizedAppService authorizedApps, AuditTrail audit, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.jdbc = jdbc;
        this.sessions = sessions;
        this.authorizedApps = authorizedApps;
        this.audit = audit;
        this.events = events;
        this.clock = clock;
    }

    /** An admin (or the runbook) deletes someone's account; {@code confirmName} is their Clubroom name, typed. */
    @Transactional
    public void delete(Actor admin, UUID userId, String confirmName, String reason) {
        if (reason == null || reason.isBlank()) {
            throw new InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");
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
        String placeholderName = "deleted-" + userId.toString().replace("-", "");
        jdbc.update("""
            update identity.users set status = 'DELETED', deleted_at = ?, login = ?, handle = ?, handle_auto = false,
                handle_changed_at = null, display_name = ?, email = null, bio = null, password_hash = null,
                ft_id = null, ft_login = null, expected_ft_login = null, ft_login_override = null, show_ft_login = false,
                ft_avatar_url = null, ft_avatar_removed_url = null, ft_pool_year = null, ft_pool_month = null,
                ft_alumni = false, ft_staff = false, ft_active = null, local_label = default, label_override = null,
                avatar_url = null, avatar_source = null, avatar_media_id = null, avatar_upload_url = null,
                welcome_pending = false, password_must_change = false, updated_at = ?, version = version + 1
            where id = ?""", Timestamp.from(now), placeholderName, placeholderName, PLACEHOLDER, Timestamp.from(now), userId);
        jdbc.update("delete from identity.two_factor_recovery_codes where user_id = ?", userId);
        jdbc.update("delete from identity.two_factor where user_id = ?", userId);
        jdbc.update("delete from identity.two_factor_lockouts where user_id = ?", userId);
        jdbc.update("delete from identity.password_resets where user_id = ?", userId);
        jdbc.update("delete from identity.personal_access_tokens where user_id = ?", userId);
        jdbc.update("delete from identity.blocks where blocker_id = ? or blocked_id = ?", userId, userId);
        authorizedApps.revokeAll(userId);
        sessions.revokeAll(userId);
        audit.record(admin.userId(), "USER_DELETED", "USER", userId.toString(), PLACEHOLDER, Map.of("reason", reason.strip()));
        events.publishEvent(new AccountDeleted(userId, admin.userId(), now));
    }
}
