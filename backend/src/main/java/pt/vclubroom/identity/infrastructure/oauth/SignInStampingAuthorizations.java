package pt.vclubroom.identity.infrastructure.oauth;

import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/**
 * Carries how and when the person signed in (E28-S02) from their browser session into the authorization, saved while
 * they're at /oauth2/authorize, so the ID token issued later at /oauth2/token (by the client, without that session)
 * can say so: AUTH_TIME as epoch seconds, AMR as space-separated values (both strings: the stored JSON only reads back
 * allow-listed types). Refreshes keep the original sign-in's.
 */
final class SignInStampingAuthorizations implements OAuth2AuthorizationService {

    static final String AUTH_TIME = "vclubroom.authTime";
    static final String AMR = "vclubroom.amr";

    private final OAuth2AuthorizationService delegate;

    SignInStampingAuthorizations(OAuth2AuthorizationService delegate) {
        this.delegate = delegate;
    }

    @Override
    public void save(OAuth2Authorization authorization) {
        delegate.save(stamped(authorization));
    }

    private static OAuth2Authorization stamped(OAuth2Authorization authorization) {
        if (authorization.getAttribute(AMR) != null
            || !(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attributes)) {
            return authorization;
        }
        HttpServletRequest request = attributes.getRequest();
        // #1610 B: Java's session or a Rust one, so an ID token carries auth_time either way
        String amr = pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.amr(request);
        Instant at = pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.authTime(request);
        if (amr == null || at == null) {
            return authorization;
        }
        return OAuth2Authorization.from(authorization).attribute(AMR, amr).attribute(AUTH_TIME, Long.toString(at.getEpochSecond())).build();
    }

    @Override
    public void remove(OAuth2Authorization authorization) {
        delegate.remove(authorization);
    }

    @Override
    public OAuth2Authorization findById(String id) {
        return delegate.findById(id);
    }

    @Override
    public OAuth2Authorization findByToken(String token, OAuth2TokenType tokenType) {
        return delegate.findByToken(token, tokenType);
    }
}
