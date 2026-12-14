package pt.vclubroom.identity.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.time.Instant;
import java.util.Map;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.SignInMethodsService;
import pt.vclubroom.identity.application.SignInMethodsService.SignInMethods;
import pt.vclubroom.identity.infrastructure.security.FortyTwoLinkIntent;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Settings › Sign-in methods (E37-S01). Changes carry proof: the account's password, or a sign-in from the last 10
 * minutes when it has none (SIGN_IN_AGAIN).
 */
@RestController
@RequestMapping("/api/me/sign-in-methods")
class SignInMethodsController {

    record Proof(String password) { }

    /**
     * logOutOtherDevices (#1188, SD-1): a first password ends the other sessions too unless this is false. removeAccess
     * (#1399, DE-1b): a change also ends every personal access token and app access; absent is false.
     */
    record PasswordChange(String currentPassword, String newPassword, Boolean logOutOtherDevices, Boolean removeAccess) { }

    record NewPassword(String newPassword) { }

    private final SignInMethodsService methods;
    private final pt.vclubroom.identity.application.AccessRestoreService restore;
    private final pt.vclubroom.identity.application.LocalAccountService accounts;

    private final java.time.Clock clock;

    SignInMethodsController(SignInMethodsService methods, pt.vclubroom.identity.application.AccessRestoreService restore,
                            pt.vclubroom.identity.application.LocalAccountService accounts, java.time.Clock clock) {
        this.clock = clock;
        this.methods = methods;
        this.restore = restore;
        this.accounts = accounts;
    }

    /** E37-S06: after logging in with an admin's temporary password, the person's own (no other proof needed). */
    @PutMapping("/temporary-password")
    SignInMethods replaceTemporaryPassword(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody NewPassword request) {
        restore.replaceTemporaryPassword(me.userId(), request.newPassword(), accounts);
        return methods.of(me.userId());
    }

    @GetMapping
    SignInMethods mine(@AuthenticationPrincipal AuthenticatedUser me) {
        return methods.of(me.userId());
    }

    /** Starts linking 42: after the proof, the app sends the browser to the returned address, and back here. */
    @PostMapping("/forty-two")
    Map<String, String> startLink(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody(required = false) Proof proof,
                                  HttpServletRequest http) {
        methods.checkCanLink(me.userId(), proof == null ? null : proof.password(), lastProof(http));
        FortyTwoLinkIntent.start(http.getSession(true), me.userId(), clock.instant());
        return Map.of("redirect", "/oauth2/authorization/fortytwo");
    }

    @DeleteMapping("/forty-two")
    SignInMethods unlink(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody(required = false) Proof proof,
                         HttpServletRequest http) {
        return methods.unlinkFortyTwo(me.userId(), proof == null ? null : proof.password(), lastProof(http));
    }

    /** A first password (after a recent sign-in), or a new one (with the current one). */
    @PutMapping("/password")
    SignInMethods setPassword(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody PasswordChange change,
                              HttpServletRequest http) {
        HttpSession session = http.getSession(false);
        return methods.setPassword(me.userId(), change.currentPassword(), change.newPassword(), signedInAt(http),
            session == null ? null : session.getId(), !Boolean.FALSE.equals(change.logOutOtherDevices()),
            Boolean.TRUE.equals(change.removeAccess()));
    }

    @DeleteMapping("/password")
    SignInMethods removePassword(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody(required = false) Proof proof,
                                 HttpServletRequest http) {
        return methods.removePassword(me.userId(), proof == null ? null : proof.password(), lastProof(http));
    }

    /** #1372: the later of this session's sign-in and its last "Confirm it's you". */
    private static Instant lastProof(HttpServletRequest http) {
        return SecondFactorSessions.lastProof(http.getSession(false));
    }

    private static Instant signedInAt(HttpServletRequest http) {
        HttpSession session = http.getSession(false);
        Object at = session == null ? null : session.getAttribute(SecondFactorSessions.AUTH_TIME);
        return at instanceof Instant instant ? instant : null;
    }
}
