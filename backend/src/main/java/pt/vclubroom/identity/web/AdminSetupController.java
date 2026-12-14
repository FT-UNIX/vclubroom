package pt.vclubroom.identity.web;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import pt.vclubroom.identity.application.AdminSetupService;
import pt.vclubroom.identity.application.EmailConfirmationService;
import pt.vclubroom.shared.error.UnavailableException;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** #1338 (FR-E1, AE-1): the first admin's account step, and confirming an email address. */
@RestController
class AdminSetupController {

    private final AdminSetupService setup;
    private final EmailConfirmationService confirmations;

    AdminSetupController(AdminSetupService setup, EmailConfirmationService confirmations) {
        this.setup = setup;
        this.confirmations = confirmations;
    }

    record AccountStep(String displayName, String email, String newPassword) { }

    /** emailSent: false only when this install doesn't send mail (the step is saved all the same). */
    record AccountSaved(boolean emailSent) { }

    record ConfirmLink(String token) { }

    /** The address the link confirmed, for the page to say. */
    record Confirmed(String email) { }

    /** Step 1 of the first admin's setup: name, email and their own password, at once. */
    @PutMapping("/api/me/admin-setup")
    AccountSaved saveAccount(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody AccountStep body) {
        return new AccountSaved(setup.saveAccount(me.userId(), body.displayName(), body.email(), body.newPassword()));
    }

    /** Sends the confirm link again: 204, or 503 MAIL_NOT_SENT where this install doesn't send mail. */
    @PostMapping("/api/me/email/confirmation")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void sendAgain(@AuthenticationPrincipal AuthenticatedUser me) {
        if (!confirmations.resend(me.userId())) {
            throw new UnavailableException("MAIL_NOT_SENT", "We couldn't send the link right now.");
        }
    }

    /**
     * #1338 (comment 14026): what /confirm-email?token=… would confirm, for the page to ask "Confirm a•••@gmail.com
     * for @rui?" before its button. Never uses the link: 404 EMAIL_CONFIRMATION_NOT_FOUND or 410 (USED, REPLACED, EXPIRED)
     * as confirming would answer.
     */
    @GetMapping("/api/public/email-confirmation")
    EmailConfirmationService.Preview preview(@RequestParam(name = "token", required = false) String token) {
        return confirmations.preview(token);
    }

    /** From /confirm-email?token=…, logged in or not, once its button is pressed: the address it confirmed. */
    @PostMapping("/api/public/email-confirmation")
    Confirmed confirm(@RequestBody ConfirmLink body) {
        return new Confirmed(confirmations.confirm(body.token()));
    }
}
