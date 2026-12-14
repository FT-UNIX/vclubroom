package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.function.Supplier;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.csrf.CsrfTokenRequestAttributeHandler;
import org.springframework.security.web.csrf.CsrfTokenRequestHandler;
import org.springframework.security.web.csrf.XorCsrfTokenRequestAttributeHandler;
import org.springframework.util.StringUtils;

/**
 * CSRF handling for a single-page app (Spring Security reference, "Single-Page Applications").
 * The SPA reads the XSRF-TOKEN cookie and echoes it raw in the X-XSRF-TOKEN header, and only the header counts
 * (#1510), as in the Rust edge (csrf.rs). A _csrf form field is never read: double-submit only compares it with the
 * cookie, and a page on a sibling subdomain can set that cookie, then post a plain HTML form, which needs no CORS
 * preflight and can't add a header.
 */
final class SpaCsrfTokenRequestHandler implements CsrfTokenRequestHandler {

    private final CsrfTokenRequestHandler plain = new CsrfTokenRequestAttributeHandler();
    private final CsrfTokenRequestHandler xor = new XorCsrfTokenRequestAttributeHandler();

    @Override
    public void handle(HttpServletRequest request, HttpServletResponse response, Supplier<CsrfToken> csrfToken) {
        // BREACH protection for server-rendered responses that embed the token.
        this.xor.handle(request, response, csrfToken);
        // Load the deferred token so CookieCsrfTokenRepository writes the XSRF-TOKEN cookie on every response.
        csrfToken.get();
    }

    @Override
    public String resolveCsrfTokenValue(HttpServletRequest request, CsrfToken csrfToken) {
        String headerValue = request.getHeader(csrfToken.getHeaderName());
        return StringUtils.hasText(headerValue) ? this.plain.resolveCsrfTokenValue(request, csrfToken) : null;
    }
}
