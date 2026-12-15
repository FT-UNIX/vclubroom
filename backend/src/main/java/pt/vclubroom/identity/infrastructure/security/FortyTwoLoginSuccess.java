package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.authentication.AuthenticationSuccessHandler;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Where a Login with 42 lands. A link from Settings that went through goes back there: that browser is already signed
 * in, second factor included (E37-S01). Anything else is a sign-in, with its second factor when the account has one
 * (E23-S02). #1414: a leftover intent alone never counts as a link; it's cleared either way. The sign-in's step goes
 * first, and if it fails nobody stays signed in: the login filter has already saved the full authentication.
 */
final class FortyTwoLoginSuccess implements AuthenticationSuccessHandler {

    private final SecondFactorSessions secondFactor;

    FortyTwoLoginSuccess(SecondFactorSessions secondFactor) {
        this.secondFactor = secondFactor;
    }

    @Override
    public void onAuthenticationSuccess(HttpServletRequest request, HttpServletResponse response, Authentication authentication)
        throws IOException {
        if (FortyTwoLinkIntent.linked(request)) {
            FortyTwoLinkIntent.finish(request.getSession(false));
            response.sendRedirect(AppLinks.securitySettings() + "?linked=forty-two");
            return;
        }
        boolean needsCode;
        try {
            needsCode = secondFactor.signIn(authentication, request, response);
        } catch (RuntimeException | Error e) {
            secondFactor.discard(request, response);
            throw e;
        }
        FortyTwoLinkIntent.finish(request.getSession(false));
        response.sendRedirect(needsCode ? AppLinks.secondFactor() : AppLinks.home());
    }
}
