package pt.vclubroom.support.web;

import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.support.application.SupportService;
import pt.vclubroom.support.application.SupportService.CantLogIn;

/** E37-S06: "I can't log in", from the sign-in page, without being signed in (rate-limited per address). */
@RestController
class CantLogInController {

    private final SupportService support;
    private final pt.vclubroom.shared.web.AddressHasher addresses;

    CantLogInController(SupportService support, pt.vclubroom.shared.web.AddressHasher addresses) {
        this.support = support;
        this.addresses = addresses;
    }

    /**
     * #1546: the answer is the same whether the request opened a ticket or joined an open one, and never carries the
     * request's number (that's in the email): the number would tell a stranger a request exists for that address.
     */
    @PostMapping("/api/public/support/cant-log-in")
    @ResponseStatus(HttpStatus.CREATED)
    Map<String, String> submit(@RequestBody CantLogIn form, jakarta.servlet.http.HttpServletRequest http) {
        support.submitCantLogIn(form, addresses.hash(http.getRemoteAddr()));
        return Map.of();
    }
}
