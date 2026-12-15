package pt.vclubroom.identity.web;

import pt.vclubroom.identity.events.AdminRightsChanged;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.AdminUserView;
import pt.vclubroom.identity.application.AccessTokenService;
import pt.vclubroom.identity.application.LocalAccountService;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.web.dto.CreateLocalAccountRequest;
import pt.vclubroom.identity.web.dto.PasswordRequest;
import pt.vclubroom.identity.web.dto.UpdateUserRequest;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.shared.web.PageResponse;

/** /api/admin/users (identity.md §7, E15-S02). SecurityConfig limits /api/admin/** to admins. */
@RestController
@RequestMapping("/api/admin/users")
class AdminUserController {

    private final pt.vclubroom.identity.application.AccessRestoreService restore;

    private final LocalAccountService accounts;
    private final AccessTokenService tokens;
    private final TwoFactorService twoFactor;

    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final pt.vclubroom.identity.api.UserDirectory users;

    private final org.springframework.context.ApplicationEventPublisher events;
    private final java.time.Clock clock;

    AdminUserController(LocalAccountService accounts, AccessTokenService tokens, TwoFactorService twoFactor,
                        pt.vclubroom.audit.api.AuditTrail audit, pt.vclubroom.identity.api.UserDirectory users,
                        pt.vclubroom.identity.application.AccessRestoreService restore,
                        org.springframework.context.ApplicationEventPublisher events, java.time.Clock clock) {
        this.restore = restore;
        this.events = events;
        this.clock = clock;
        this.audit = audit;
        this.users = users;
        this.accounts = accounts;
        this.tokens = tokens;
        this.twoFactor = twoFactor;
    }

    @GetMapping
    PageResponse<AdminUserView> list(@RequestParam(name = "query", required = false) String query,
                                     @RequestParam(name = "page", defaultValue = "0") int page,
                                     @RequestParam(name = "size", defaultValue = "20") int size) {
        return accounts.list(query, Math.max(page, 0), Math.clamp(size, 1, 100));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @org.springframework.transaction.annotation.Transactional
    AdminUserView create(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody CreateLocalAccountRequest request) {
        String reason = request.admin() ? pt.vclubroom.shared.error.AuditReasons.require(request.reason()) : null;   // R9A-1
        AdminUserView created = accounts.create(request.toAccount());
        java.util.Map<String, String> details = new java.util.LinkedHashMap<>();
        details.put("role", String.valueOf(created.role()));
        if (reason != null) {
            details.put("reason", reason);
        }
        audit.record(me.userId(), "USER_CREATED", "USER", created.id().toString(), created.login(), details);   // E35
        if (request.admin()) {                                  // #1251: an account made as an admin is a grant, told as one
            tellAdmins(me, created.id(), AdminRightsChanged.Change.GRANTED, reason);
        }
        return created;
    }

    private String login(UUID userId) {
        return users.findById(userId).map(pt.vclubroom.identity.api.UserSummary::login).orElse(null);
    }

    @PatchMapping("/{userId}")
    @org.springframework.transaction.annotation.Transactional
    AdminUserView update(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                         @RequestBody UpdateUserRequest request) {
        // U-21, #1251 (R9A-10/11): Make admin, Remove admin, Disable and Enable each say why, and each is its own
        // entry, written only when it changed something (pressing Make admin twice is one grant)
        if (me.userId().equals(userId)) {                                       // before the lookup: said the same way
            throw new pt.vclubroom.shared.error.BusinessRuleException("CANNOT_CHANGE_SELF",
                "Ask another admin to change your own role or status.");
        }
        AdminUserView before = accounts.find(userId);
        // U-242 A: a disable ends admin rights, so granting them in the same change is refused; only an actual grant and
        // an actual disable together (a client echoing an admin's current role while disabling them is fine)
        if (request.platformRole() == pt.vclubroom.identity.api.PlatformRole.ADMIN && before.role() != request.platformRole()
            && request.status() == pt.vclubroom.identity.domain.UserStatus.DISABLED && before.status() != request.status()) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("INVALID_REQUEST",
                "Make someone an admin or disable their account, not both at once.");
        }
        boolean roleChanges = request.platformRole() != null && request.platformRole() != before.role();
        boolean statusChanges = request.status() != null && request.status() != before.status();
        String reason = roleChanges || statusChanges ? pt.vclubroom.shared.error.AuditReasons.require(request.reason()) : null;
        AdminUserView updated = accounts.update(me.actor(), userId, request.platformRole(), request.status(), request.removePosts());
        if (roleChanges) {
            boolean granted = request.platformRole() == pt.vclubroom.identity.api.PlatformRole.ADMIN;
            audit.record(me.userId(), granted ? "ADMIN_GRANTED" : "ADMIN_REMOVED",
                "USER", userId.toString(), updated.login(), java.util.Map.of("reason", reason));
            boolean disables = statusChanges && request.status() == pt.vclubroom.identity.domain.UserStatus.DISABLED;
            if (!disables) {                                                // one notice: the DISABLED one says it all
                tellAdmins(me, userId, granted ? AdminRightsChanged.Change.GRANTED : AdminRightsChanged.Change.REMOVED, reason);
            }
        }
        if (statusChanges) {
            java.util.Map<String, String> details = new java.util.LinkedHashMap<>();
            details.put("reason", reason);
            if (request.removePosts() != null && request.status() == pt.vclubroom.identity.domain.UserStatus.DISABLED) {
                details.put("removePosts", request.removePosts());                      // #1215 (MO-4)
            }
            audit.record(me.userId(), request.status() == pt.vclubroom.identity.domain.UserStatus.DISABLED ? "ACCOUNT_DISABLED" : "ACCOUNT_ENABLED",
                "USER", userId.toString(), updated.login(), details);
            if (request.status() == pt.vclubroom.identity.domain.UserStatus.DISABLED
                && before.role() == pt.vclubroom.identity.api.PlatformRole.ADMIN) {
                if (!roleChanges) {                                         // U-242 A: the disable removed admin rights too
                    audit.record(me.userId(), "ADMIN_REMOVED", "USER", userId.toString(), updated.login(),
                        java.util.Map.of("reason", reason, "withDisable", "true"));
                }
                tellAdmins(me, userId, AdminRightsChanged.Change.DISABLED, reason);   // one notice covers both
            }
        }
        if (request.labelOverride() != null) {                                               // U-16: "" back to automatic
            updated = accounts.overrideLabel(userId, request.labelOverride());
            audit.record(me.userId(), "USER_LABEL_CHANGED", "USER", userId.toString(), updated.login(), java.util.Map.of(
                "override", updated.labelOverride() == null ? "automatic" : updated.labelOverride()));
        }
        if (request.fortyTwoLoginVisibility() != null) {                                     // U-15
            updated = accounts.overrideFortyTwoLogin(userId, request.fortyTwoLoginVisibility());
            audit.record(me.userId(), "USER_42_LOGIN_VISIBILITY_CHANGED", "USER", userId.toString(), updated.login(), java.util.Map.of(
                "visibility", updated.fortyTwoLoginVisibility() == null ? "platform" : updated.fortyTwoLoginVisibility()));
        }
        if (request.expectedFortyTwoLogin() != null) {                                       // E37-S02
            updated = accounts.expectFortyTwoLogin(userId, request.expectedFortyTwoLogin());
            audit.record(me.userId(), updated.expectedFortyTwoLogin() == null ? "USER_42_EXPECTATION_CLEARED" : "USER_42_EXPECTED",
                "USER", userId.toString(), updated.login(), java.util.Map.of("fortyTwoLogin", String.valueOf(updated.expectedFortyTwoLogin())));
        }
        return updated;
    }

    /** reason (#1525): optional until the restore dialog asks for it, then required (AF-10's pattern). */
    record RestoreRequest(String method, String ticket, String reason) { }

    /** E37-S06: restore someone's access after checking it's them; never an admin's. */
    @PostMapping("/{userId}/restore-access")
    @org.springframework.transaction.annotation.Transactional
    pt.vclubroom.identity.application.AccessRestoreService.Restored restoreAccess(@AuthenticationPrincipal AuthenticatedUser me,
                                                                                @PathVariable("userId") UUID userId,
                                                                                @RequestBody RestoreRequest request) {
        String why = pt.vclubroom.shared.error.AuditReasons.optional(request.reason());   // #1525: recorded when given
        var restored = restore.restore(userId, request.method());
        var details = new java.util.LinkedHashMap<String, Object>();
        details.put("method", restored.method());
        details.put("ticket", request.ticket() == null || request.ticket().isBlank() ? "-" : request.ticket().strip());
        if (why != null) {
            details.put("reason", why);
        }
        audit.record(me.userId(), "ACCESS_RESTORED", "USER", userId.toString(), null, details);
        return restored;
    }

    @PostMapping("/{userId}/password")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @org.springframework.transaction.annotation.Transactional
    void resetPassword(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                       @Valid @RequestBody PasswordRequest request) {
        String reason = pt.vclubroom.shared.error.AuditReasons.require(request.reason());   // #1251: the reset says why
        accounts.resetPassword(me.actor(), userId, request.temporaryPassword());            // #1525: never another admin's
        audit.record(me.userId(), "USER_PASSWORD_RESET", "USER", userId.toString(), login(userId), java.util.Map.of("reason", reason));
    }

    /** Every personal access token of this person stops working (E20-S02). */
    @DeleteMapping("/{userId}/tokens")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @org.springframework.transaction.annotation.Transactional
    void revokeTokens(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                      @RequestBody(required = false) ReasonRequest body,
                      @org.springframework.web.bind.annotation.RequestParam(name = "reason", required = false) String reason) {
        String why = pt.vclubroom.shared.error.AuditReasons.require(reasonOf(body, reason));   // U-21, F384-7
        tokens.revokeAll(userId);
        audit.record(me.userId(), "USER_TOKENS_REVOKED", "USER", userId.toString(), login(userId), java.util.Map.of("reason", why));
    }

    /** For a lost phone (E23-S03): never your own. The person is told in the app and by email. */
    @DeleteMapping("/{userId}/two-factor")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @org.springframework.transaction.annotation.Transactional
    void resetTwoFactor(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                        @RequestBody(required = false) ReasonRequest body,
                        @org.springframework.web.bind.annotation.RequestParam(name = "reason", required = false) String reason) {
        String why = pt.vclubroom.shared.error.AuditReasons.require(reasonOf(body, reason));   // U-21, F384-7
        twoFactor.resetByAdmin(me.actor(), userId);
        audit.record(me.userId(), "USER_TWO_FACTOR_RESET", "USER", userId.toString(), login(userId), java.util.Map.of("reason", why));
    }

    /** R9A-10/11: the other admins hear of it, after the commit, with the reason. */
    private void tellAdmins(AuthenticatedUser me, UUID userId, AdminRightsChanged.Change change, String reason) {
        events.publishEvent(new AdminRightsChanged(me.userId(), userId, change, reason, clock.instant()));
    }

    /** #496 (R9A-7): a reason goes in the body, never the URL (access logs keep URLs). */
    record ReasonRequest(String reason) { }

    /**
     * The body's reason; the ?reason= query only while the app still sends it that way, for one release, so the two
     * can merge in either order. Drop the query once the app sends the body.
     */
    private static String reasonOf(ReasonRequest body, String query) {
        return body != null && body.reason() != null && !body.reason().isBlank() ? body.reason() : query;
    }
}
