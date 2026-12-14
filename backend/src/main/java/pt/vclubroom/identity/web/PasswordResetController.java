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
    private final pt.vclubroom.shared.web.AddressHasher addresses;

    PasswordResetController(PasswordResetService resets, pt.vclubroom.shared.web.AddressHasher addresses) {
        this.resets = resets;
        this.addresses = addresses;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void request(@RequestBody ResetRequest request, jakarta.servlet.http.HttpServletRequest http) {
        resets.request(request.loginOrEmail(), addresses.hash(http.getRemoteAddr()));   // #1546: kept only as a keyed hash
    }

    @PostMapping("/confirm")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void reset(@RequestBody NewPassword request) {
        resets.reset(request.token(), request.newPassword());
    }
}
