package pt.vclubroom.identity.web;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.PasswordResetService;

/** "Forgot password?" without being signed in (E37-S03); the request answers the same whatever is behind it. */
@RestController
@RequestMapping("/api/public/password-reset")
class PasswordResetController {

    record ResetRequest(String loginOrEmail) { }

    record NewPassword(String token, String newPassword) { }

    private final PasswordResetService resets;

    PasswordResetController(PasswordResetService resets) {
        this.resets = resets;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void request(@RequestBody ResetRequest request) {
        resets.request(request.loginOrEmail());
    }

    /** #1332 (SF-3): what can still use the account (tokens, allowed apps), for the success page to point at. */
    @PostMapping("/confirm")
    pt.vclubroom.identity.application.RemainingAccess.AccessLeft reset(@RequestBody NewPassword request) {
        return resets.reset(request.token(), request.newPassword());
    }
}
