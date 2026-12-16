package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.AuthProvider;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.domain.UserStatus;
import pt.vclubroom.identity.domain.TwoFactor;
import pt.vclubroom.identity.persistence.TwoFactorRepository;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.PageResponse;

/**
 * Admin user management and local passwords (identity.md §7, D-09): local accounts are created by admins only, with
 * a temporary password their owner changes in /settings. A role or status change, or a reset password, ends every
 * session of that user at once (BR-24).
 */
@Service
public class LocalAccountService {

    /** Like 42 logins: lowercase letters, digits, dots, dashes and underscores, 3 to 30 characters. */
    private static final Pattern LOGIN = Pattern.compile("[a-z0-9][a-z0-9._-]{2,29}");
    static final int MIN_PASSWORD = 10;
    static final int MAX_PASSWORD_BYTES = 72;                                  // all bcrypt reads; it refuses more

    public record NewLocalAccount(String login, String displayName, String email, String temporaryPassword, boolean admin,
                                  String expectedFortyTwoLogin, pt.vclubroom.identity.api.AccountLabel label) {
        public NewLocalAccount(String login, String displayName, String email, String temporaryPassword, boolean admin) {
            this(login, displayName, email, temporaryPassword, admin, null, null);
        }

        public NewLocalAccount(String login, String displayName, String email, String temporaryPassword, boolean admin,
                               String expectedFortyTwoLogin) {
            this(login, displayName, email, temporaryPassword, admin, expectedFortyTwoLogin, null);
        }
    }

    private static final java.util.regex.Pattern FT_LOGIN = java.util.regex.Pattern.compile("[a-z0-9][a-z0-9-]{0,31}");

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final SessionRevocationService sessions;
    private final CredentialRevocation revocation;
    private final TwoFactorRepository twoFactors;
    private final Clock clock;
    private final org.springframework.context.ApplicationEventPublisher events;
    private final PasswordCheck passwordCheck;

    LocalAccountService(UserRepository users, PasswordEncoder passwordEncoder, SessionRevocationService sessions,
                        CredentialRevocation revocation, TwoFactorRepository twoFactors, Clock clock,
                        org.springframework.context.ApplicationEventPublisher events, ClubroomNameService names,
                        PasswordCheck passwordCheck) {
        this.passwordCheck = passwordCheck;
        this.names = names;
        this.events = events;
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.sessions = sessions;
        this.revocation = revocation;
        this.twoFactors = twoFactors;
        this.clock = clock;
    }

    /** Every account, by login; query matches the start of a login or any part of a name. */
    @Transactional(readOnly = true)
    public PageResponse<AdminUserView> list(String query, int page, int size) {
        String q = query == null ? "" : query.strip();
        page = Math.max(page, 0);                                         // #1174: ?page=-1 or ?size=0 were a 500,
        size = Math.min(Math.max(size, 1), 100);                          // and ?size=100000 read every account
        var found = users.searchAll(q, PageRequest.of(page, size, Sort.by("login")));
        Set<UUID> withSecondFactor = twoFactors.findConfirmedAmong(found.map(User::id).getContent());
        long admins = activeAdmins();                                         // #1525: once for the page
        return new PageResponse<>(found.map(u -> view(u, withSecondFactor.contains(u.id()), admins)).getContent(), page, size,
            found.getTotalElements());
    }

    @Transactional
    public AdminUserView create(NewLocalAccount account) {
        String login = account.login() == null ? "" : account.login().strip().toLowerCase();
        if (!LOGIN.matcher(login).matches()) {
            throw new InvalidRequestException("INVALID_LOGIN",
                "Use 3 to 30 lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit.");
        }
        if (users.existsByLoginIgnoreCase(login) || users.existsOtherWithHandleOrLogin(login, UUID.randomUUID())
            || pt.vclubroom.identity.domain.HandleRules.RESERVED.contains(login)) {         // BR-23: 42 logins too; U-15: names
            throw new ConflictException("LOGIN_TAKEN", "Someone already uses the login " + login + ".");
        }
        String email = account.email() == null || account.email().isBlank() ? null : account.email().strip();
        String temporary = encode(account.temporaryPassword());
        User user = User.createLocal(login, account.displayName().strip(), email, temporary,
            account.admin() ? PlatformRole.ADMIN : PlatformRole.USER, clock.instant());
        user.temporaryPassword(temporary, clock.instant());   // #1267: only the person knows their password once they're in
        String expected = expectedLogin(account.expectedFortyTwoLogin(), null);
        if (expected != null) {
            user.expectFortyTwoLogin(expected, clock.instant());                          // E37-S02
        }
        if (account.label() != null) {
            user.chooseLocalLabel(account.label(), clock.instant());                      // U-16: INVALID_LABEL
        }
        return view(users.save(user));
    }

    /** U-16: an admin overrides someone's label; "" or null with clear goes back to the derived one. */
    @Transactional
    public AdminUserView overrideLabel(UUID userId, String override) {
        String value = override == null || override.isBlank() ? null : override.strip().toUpperCase(java.util.Locale.ROOT);
        if (value != null && !java.util.Set.of("STAFF", "ALUMNI", "GUEST", "PARTNER", "NONE").contains(value)) {
            throw new InvalidRequestException("INVALID_LABEL", "Use Staff, Alumni, Guest, Partner or no label.");
        }
        User user = load(userId);
        user.overrideLabel(value, clock.instant());
        return view(user);
    }

    /** E37-S02: set, change or clear (blank) the 42 login an account is prepared for. */
    @Transactional
    public AdminUserView expectFortyTwoLogin(UUID userId, String login) {
        User user = load(userId);
        user.expectFortyTwoLogin(expectedLogin(login, userId), clock.instant());          // FORTY_TWO_ALREADY_LINKED
        return view(user);
    }

    /** null for blank; otherwise a 42-style login no other account has linked or is prepared for. */
    private String expectedLogin(String raw, UUID self) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String login = raw.strip().toLowerCase();
        if (!FT_LOGIN.matcher(login).matches()) {
            throw new InvalidRequestException("INVALID_FORTY_TWO_LOGIN", "Use the person's 42 login: lowercase letters, digits and dashes.");
        }
        if (users.existsByFtLoginIgnoreCase(login)) {
            throw new ConflictException("FORTY_TWO_LINKED_ELSEWHERE", "Another account is already linked to the 42 login " + login + ".");
        }
        users.findPreparedFor(login).filter(other -> !other.id().equals(self)).ifPresent(other -> {
            throw new ConflictException("FORTY_TWO_ALREADY_EXPECTED", "Another account is already prepared for " + login + ".");
        });
        return login;
    }

    /** One account as the console shows it; USER_NOT_FOUND as update does. */
    @Transactional(readOnly = true)
    public AdminUserView find(UUID userId) {
        return view(load(userId));
    }

    /** Role and/or status; never your own, so an admin can't lock themselves out by mistake. */
    @Transactional
    public AdminUserView update(Actor admin, UUID userId, PlatformRole role, UserStatus status) {
        return update(admin, userId, role, status, null);
    }

    /** removePosts (#1215, MO-4): with a disable, DAY, WEEK or ALL of what they wrote is removed too. */
    @Transactional
    public AdminUserView update(Actor admin, UUID userId, PlatformRole role, UserStatus status, String removePosts) {
        if (admin.userId().equals(userId)) {
            throw new BusinessRuleException("CANNOT_CHANGE_SELF", "Ask another admin to change your own role or status.");
        }
        User user = load(userId);
        if (user.status() == UserStatus.DELETED) {
            throw new BusinessRuleException("ACCOUNT_DELETED", "This account was deleted.");
        }
        if (status == UserStatus.DELETED) {                 // #1226: only through Delete account, which clears the row
            throw new InvalidRequestException("STATUS_INVALID", "Use Delete account to delete an account.");
        }
        boolean demotes = role != null && role != PlatformRole.ADMIN && user.isAdmin();
        boolean disables = status == UserStatus.DISABLED && user.status() != UserStatus.DISABLED && user.isAdmin();
        UserStatus after = status != null ? status : user.status();
        if (role == PlatformRole.ADMIN && !user.isAdmin() && after != UserStatus.ACTIVE) {   // the code review: no admin rights
            String name = user.displayName() == null || user.displayName().isBlank() ? "@" + user.handle() : user.displayName();
            throw new BusinessRuleException("ACCOUNT_DISABLED",                              // on an account that can't use them
                name + "'s account is disabled. Enable it first, then make them an admin.");
        }
        if (demotes || disables) {
            requireAnotherAdmin(admin, user);
        }
        boolean changed = false;
        if (role != null && role != user.platformRole()) {
            user.changeRole(role, clock.instant());
            changed = true;
        }
        if (status != null && status != user.status()) {
            java.time.Instant now = clock.instant();
            if (status == UserStatus.DISABLED) {
                user.disable(now);
                if (user.isAdmin()) {                       // U-242 A: a disable ends admin rights; Enable brings back a member
                    user.changeRole(PlatformRole.USER, now);
                }
                events.publishEvent(new pt.vclubroom.identity.events.AccountDisabled(userId, admin.userId(), now, since(removePosts, now)));
            } else {
                user.enable(now);
                events.publishEvent(new pt.vclubroom.identity.events.AccountEnabled(userId, admin.userId(), now));
            }
            changed = true;
        }
        if (changed) {
            sessions.revokeAll(userId);                     // the session holds the old role: log in again (BR-24)
        }
        // U-243 A: personal tokens and the apps they allowed are paused, not revoked: both are refused while the account
        // isn't active (AccessTokenService, OAuthAccessTokens, and a refresh in OAuthServerConfig) and work again on Enable
        return view(user);
    }

    private static java.time.Instant since(String removePosts, java.time.Instant now) {
        if (removePosts == null || removePosts.isBlank()) {
            return null;
        }
        return switch (removePosts) {
            case "DAY" -> now.minus(java.time.Duration.ofHours(24));
            case "WEEK" -> now.minus(java.time.Duration.ofDays(7));
            case "ALL" -> java.time.Instant.EPOCH;
            default -> throw new pt.vclubroom.shared.error.InvalidRequestException("REMOVE_POSTS_INVALID",
                "Choose the last 24 hours, the last 7 days, or everything.");
        };
    }

    /**
     * A new temporary password for a local account, which they change after logging in (#1267); its sessions, tokens
     * and app access end, as with Restore access (#1399).
     */
    @Transactional
    public void resetPassword(Actor admin, UUID userId, String temporaryPassword) {
        if (admin.userId().equals(userId)) {                                    // #1525: your own goes through Settings
            throw new BusinessRuleException("CANNOT_CHANGE_SELF", "Change your own password in Settings › Account and security.");
        }
        User loaded = load(userId);
        if (loaded.status() == UserStatus.DELETED) {                            // #1226: a placeholder has nothing to reset
            throw new BusinessRuleException("ACCOUNT_DELETED", "This account was deleted.");
        }
        User user = requireLocal(loaded);
        if (user.isAdmin()) {                                                   // #1525: one admin can't take over another
            throw new ForbiddenException("ADMIN_ACCOUNT",
                user.displayName() + " is an admin, so their password can only be reset by Clubroom's owner.");
        }
        user.temporaryPassword(encode(temporaryPassword), clock.instant());
        sessions.revokeAll(userId);
        revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.ADMIN_RESET);   // DE-1: its own opener
    }

    /**
     * #1525: someone stops being an active admin only while another stays one. The active admins are locked first, so
     * two such changes at once are decided one after the other.
     */
    private void requireAnotherAdmin(Actor actor, User leaving) {
        boolean another = users.lockActiveAdmins().stream().anyMatch(a -> !a.id().equals(leaving.id()));
        if (!another) {
            throw new BusinessRuleException("LAST_ADMIN", actor.userId().equals(leaving.id())
                ? "You're Clubroom's only admin. Make someone else an admin first."
                : leaving.displayName() + " is Clubroom's only admin. Make someone else an admin first.");
        }
    }

    /**
     * The owner of a local account; their other browsers are logged out, this one stays. With {@code removeAccess}
     * (#1399, DE-1b) their tokens and app access end too.
     */
    @Transactional
    public void changeOwnPassword(UUID userId, String currentPassword, String newPassword, String keptSessionId,
                                  boolean removeAccess) {
        User user = load(userId);
        if (user.passwordHash() == null) {
            throw new BusinessRuleException("NO_PASSWORD", "This account has no password yet: set one in Sign-in methods.");
        }
        try {
            passwordCheck.check(user, currentPassword);     // #1331: counts toward the pause, as every password check does
        } catch (pt.vclubroom.shared.error.InvalidRequestException wrong) {
            throw new BusinessRuleException("WRONG_PASSWORD", "Your current password is not right.");   // its field's own code
        }
        user.changePasswordHash(encode(newPassword), clock.instant());
        sessions.revokeAllExcept(userId, keptSessionId);
        CredentialRevocation.Kept kept = removeAccess ? CredentialRevocation.Kept.NOTHING : revocation.kept(userId);
        if (removeAccess) {
            revocation.revokeTokensAndApps(userId, CredentialRevocation.Cause.CHANGED);
        }
        events.publishEvent(new pt.vclubroom.identity.events.SignInMethodChanged(userId, "PASSWORD_CHANGED", user.ftLogin(),
            clock.instant(), kept.tokens(), kept.apps(), kept.calendarLink()));                                 // E37-S01
    }

    private User load(UUID userId) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (user.mergedInto() != null) {
            throw new BusinessRuleException("ACCOUNT_MERGED", "This account was merged into another one and can't be changed.");
        }
        return user;
    }

    private static User requireLocal(User user) {
        if (user.provider() != AuthProvider.LOCAL) {
            throw new BusinessRuleException("NOT_LOCAL_ACCOUNT", "This account logs in with 42 and has no password here.");
        }
        return user;
    }

    String encodeForSignInMethods(String password) {
        return encode(password);
    }

    private String encode(String password) {
        if (password == null || password.length() < MIN_PASSWORD) {
            throw new InvalidRequestException("WEAK_PASSWORD", "Passwords need at least " + MIN_PASSWORD + " characters.");
        }
        if (password.getBytes(StandardCharsets.UTF_8).length > MAX_PASSWORD_BYTES) {
            throw new InvalidRequestException("PASSWORD_TOO_LONG",
                "Passwords can be at most " + MAX_PASSWORD_BYTES + " bytes: about 72 letters, fewer with accents or emoji.");
        }
        return passwordEncoder.encode(password);
    }

    private final ClubroomNameService names;

    /** U-15: an admin shows or hides someone's 42 login (SHOWN, HIDDEN, "" = the platform's). */
    @Transactional
    public AdminUserView overrideFortyTwoLogin(UUID userId, String visibility) {
        return view(names.overrideFortyTwoLogin(userId, visibility));
    }

    private AdminUserView view(User u) {
        return view(u, twoFactors.findById(u.id()).map(TwoFactor::isOn).orElse(false), activeAdmins());
    }

    private long activeAdmins() {
        return users.countByPlatformRoleAndStatus(PlatformRole.ADMIN, UserStatus.ACTIVE);
    }

    private AdminUserView view(User u, boolean twoFactorEnabled, long activeAdmins) {
        String mergedInto = u.mergedInto() == null ? null : users.findById(u.mergedInto()).map(User::handle).orElse(null);  // E37-S04
        return new AdminUserView(u.id(), u.login(), u.displayName(), u.email(), u.provider(), u.platformRole(), u.status(),
            u.createdAt(), u.lastLoginAt(), twoFactorEnabled, u.ftLogin(), u.expectedFtLogin(), u.label(), u.labelOverride(),
            u.handle(), u.ftLoginOverride(), mergedInto,
            u.isAdmin() && u.status() == UserStatus.ACTIVE && activeAdmins == 1,                 // #1525 (AC-10)
            u.status() == UserStatus.DISABLED && u.disabledAsAdmin());
    }
}
