package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.authentication.session.ChangeSessionIdAuthenticationStrategy;
import org.springframework.security.web.authentication.session.SessionAuthenticationStrategy;
import org.springframework.web.bind.annotation.GetMapping;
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

    @GetMapping("/api/public/sign-in-link")
    void signIn(@RequestParam(name = "token", required = false) String token, HttpServletRequest request, HttpServletResponse response)
        throws IOException {
        var user = links.useSignInLink(token).flatMap(users::findById).filter(u -> u.isActive()).orElse(null);
        if (user == null) {
            response.sendRedirect(AppLinks.login() + "?error=link");
            return;
        }
        LocalUserDetails details = new LocalUserDetails(user.id(), user.login(), user.passwordHash(), user.isAdmin(), user.isActive());
        Authentication authenticated = UsernamePasswordAuthenticationToken.authenticated(
            new LocalPrincipal(user.id(), user.login(), user.isAdmin()), null, details.getAuthorities());
        sessionStrategy.onAuthentication(authenticated, request, response);
        String landing = AppLinks.securitySettings() + "?restored=1";
        if (secondFactor.signIn(authenticated, request, response)) {
            response.sendRedirect(AppLinks.secondFactor() + "?returnTo=" + java.net.URLEncoder.encode(landing, java.nio.charset.StandardCharsets.UTF_8));
            return;
        }
        directory.recordLogin(user.id());
        response.sendRedirect(landing);
    }
}
