package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.authentication.session.ChangeSessionIdAuthenticationStrategy;
import org.springframework.security.web.authentication.session.SessionAuthenticationStrategy;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.PasswordResetService;
import pt.vclubroom.identity.application.UserDirectoryService;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.web.AppLinks;

/**
 * E37-S06: the one-time sign-in link an admin sent while restoring access. It signs the person in (asking for their
 * second factor if they have one) and lands them on Settings › Sign-in methods to set things right.
 */
@RestController
class SignInLinkController {

    private final PasswordResetService links;
    private final UserRepository users;
    private final UserDirectoryService directory;
    private final SecondFactorSessions secondFactor;
    private final SessionAuthenticationStrategy sessionStrategy = new ChangeSessionIdAuthenticationStrategy();

    SignInLinkController(PasswordResetService links, UserRepository users, UserDirectoryService directory, SecondFactorSessions secondFactor) {
        this.links = links;
        this.users = users;
        this.directory = directory;
        this.secondFactor = secondFactor;
    }

    /**
     * #1221: opening the link only shows the confirm page; mail scanners open links, and a GET mustn't use it up.
     * Links already sent point here, so this stays.
     */
    @GetMapping("/api/public/sign-in-link")
    void open(@RequestParam(name = "token", required = false) String token, HttpServletResponse response) throws IOException {
        response.sendRedirect(token == null ? AppLinks.login() + "?error=link"
            : AppLinks.signInLink(java.net.URLEncoder.encode(token, java.nio.charset.StandardCharsets.UTF_8)));
    }

    /** Whose link it is, for "Log in as @rui?"; nothing is used up. */
    @GetMapping("/api/public/sign-in-link/preview")
    SignInLinkPreview preview(@RequestParam(name = "token", required = false) String token) {
        return links.peekSignInLink(token).flatMap(users::findById).filter(u -> u.isActive())
            .map(u -> new SignInLinkPreview(u.login()))
            .orElseThrow(SignInLinkController::invalid);
    }

    /** The confirm button: uses the link and signs in; next is where to go (the code page first, with a second factor). */
    @PostMapping("/api/public/sign-in-link")
    SignInLinkResult signIn(@RequestBody SignInLinkRequest body, HttpServletRequest request, HttpServletResponse response) {
        var user = links.useSignInLink(body == null ? null : body.token()).flatMap(users::findById).filter(u -> u.isActive())
            .orElseThrow(SignInLinkController::invalid);
        LocalUserDetails details = new LocalUserDetails(user.id(), user.login(), user.passwordHash(), user.isAdmin(), user.isActive());
        Authentication authenticated = UsernamePasswordAuthenticationToken.authenticated(
            new LocalPrincipal(user.id(), user.login(), user.isAdmin()), null, details.getAuthorities());
        sessionStrategy.onAuthentication(authenticated, request, response);
        String landing = AppLinks.securitySettings() + "?restored=1";
        if (secondFactor.signIn(authenticated, request, response)) {
            return new SignInLinkResult(AppLinks.secondFactor() + "?returnTo="
                + java.net.URLEncoder.encode(landing, java.nio.charset.StandardCharsets.UTF_8));
        }
        directory.recordLogin(user.id());
        return new SignInLinkResult(landing);
    }

    private static pt.vclubroom.shared.error.NotFoundException invalid() {
        return new pt.vclubroom.shared.error.NotFoundException("SIGN_IN_LINK_INVALID",
            "This sign-in link has expired or was already used. Ask an admin for a new one.");
    }

    record SignInLinkPreview(String login) {
    }

    record SignInLinkRequest(String token) {
    }

    record SignInLinkResult(String next) {
    }
}
