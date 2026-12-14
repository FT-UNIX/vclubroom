package pt.vclubroom.identity.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import java.time.Instant;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.application.TwoFactorSetup;
import pt.vclubroom.identity.application.TwoFactorStatus;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.identity.web.dto.TwoFactorCodeRequest;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * /api/me/two-factor (E23-S01): your authenticator app. From the app only: tokens can't change how you sign in
 * (ApiScopes). Responses that hold recovery codes are the only time those codes are shown.
 */
@RestController
@RequestMapping("/api/me/two-factor")
class TwoFactorController {

    private final TwoFactorService twoFactor;
    private final pt.vclubroom.identity.application.IdentityConfirmation confirmation;

    TwoFactorController(TwoFactorService twoFactor, pt.vclubroom.identity.application.IdentityConfirmation confirmation) {
        this.twoFactor = twoFactor;
        this.confirmation = confirmation;
    }

    /** #1188 (SD-2b): the password, or a fresh 42 login, before the code the service checks. */
    private void proveFirst(AuthenticatedUser me, TwoFactorCodeRequest request, HttpServletRequest http) {
        confirmation.confirmFirstFactor(me.userId(), request.password(), IdentityConfirmationController.fortyTwoAt(http));
    }

    @GetMapping
    TwoFactorStatus twoFactorStatus(@AuthenticationPrincipal AuthenticatedUser me) {
        return twoFactor.status(me.userId());
    }

    /** password: the account's password; accounts without one need a recent sign-in instead (#376). */
    record StartTwoFactorRequest(String password) {
    }

    /** Starts the setup: a new secret for the app, not on until confirmed. */
    @PostMapping
    TwoFactorSetup startTwoFactor(@AuthenticationPrincipal AuthenticatedUser me,
                                  @RequestBody(required = false) StartTwoFactorRequest request, HttpServletRequest http) {
        HttpSession session = http.getSession(false);
        Object signedInAt = session == null ? null : session.getAttribute(SecondFactorSessions.AUTH_TIME);
        return twoFactor.startWithProof(me.userId(), request == null ? null : request.password(),
            signedInAt instanceof Instant at ? at : null);
    }

    record RecoveryCodes(List<String> recoveryCodes) {
    }

    @PostMapping("/confirm")
    RecoveryCodes confirmTwoFactor(@AuthenticationPrincipal AuthenticatedUser me,
                                   @Valid @RequestBody TwoFactorCodeRequest request, HttpServletRequest http) {
        proveFirst(me, request, http);
        return new RecoveryCodes(twoFactor.confirm(me.userId(), request.code()));
    }

    @PostMapping("/recovery-codes")
    RecoveryCodes regenerateRecoveryCodes(@AuthenticationPrincipal AuthenticatedUser me,
                                          @Valid @RequestBody TwoFactorCodeRequest request, HttpServletRequest http) {
        proveFirst(me, request, http);
        return new RecoveryCodes(twoFactor.regenerateRecoveryCodes(me.userId(), request.code()));
    }

    /**
     * A body on DELETE: the password and the code prove it's you, with your phone, not only someone at your open browser
     * who has the phone (#1188, SD-2b).
     */
    @DeleteMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void turnOffTwoFactor(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody TwoFactorCodeRequest request,
                          HttpServletRequest http) {
        proveFirst(me, request, http);
        twoFactor.turnOff(me.userId(), request.code());
    }
}
