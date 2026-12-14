package pt.vclubroom.identity.infrastructure.security;

import io.swagger.v3.oas.annotations.Hidden;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Optional;
import java.util.TreeSet;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.AuthenticatedToken;
import pt.vclubroom.identity.application.BearerTokens;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * Who a request is from, for the Rust backend (E61-S02). nginx asks this with auth_request before it sends a request
 * to the Rust service, forwarding the visitor's cookies and Authorization header, and copies these headers onto that
 * request. It always answers 200: nginx would replace a 401 or 403 with its own bodiless page, so the verdict goes in
 * X-Vc-Auth and the Rust service gives the API's own errors.
 *
 * <ul>
 *   <li>{@code anonymous}: no session and no token.</li>
 *   <li>{@code session}: a signed-in session. X-Vc-Admin is false for an administrator held back until their second
 *       factor is set up (AdminSecondFactorFilter), and X-Vc-Admin-Held-Back says so. X-Vc-Last-Proof, X-Vc-Auth-Time
 *       (epoch seconds), X-Vc-Amr and X-Vc-Session-Id tell the session's sign-in and id (#597 B1).</li>
 *   <li>{@code second-factor-pending}: a session waiting for its second factor (SecondFactorPending).</li>
 *   <li>{@code token}: a valid personal access token or app token, with X-Vc-Token-Id and X-Vc-Scopes.</li>
 *   <li>{@code invalid-token}: an Authorization: Bearer header that isn't a valid token now.</li>
 * </ul>
 *
 * The request runs through the session chain like any other, so Spring Session refreshes the session. It isn't under
 * /api, so no rate limit counts it, and nginx never proxies /internal from outside.
 */
@Hidden
@RestController
class WhoAmIController {

    static final String PATH = "/internal/whoami";

    private final List<BearerTokens> tokens;
    private final TemporaryPasswords temporary;

    WhoAmIController(List<BearerTokens> tokens, TemporaryPasswords temporary) {
        this.tokens = tokens;
        this.temporary = temporary;
    }

    @GetMapping(PATH)
    ResponseEntity<Void> whoami(HttpServletRequest request) {
        String authorization = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (authorization != null && authorization.regionMatches(true, 0, "Bearer ", 0, 7)) {   // as SecurityConfig.BEARER
            Optional<AuthenticatedToken> token = tokens.stream()
                .flatMap(t -> t.authenticate(authorization.substring(7).trim()).stream())
                .findFirst();
            if (token.isEmpty()) {
                return answer("invalid-token").build();
            }
            AuthenticatedToken t = token.get();
            if (temporary.mustChange(t.userId())) {
                return passwordChangeRequired(t.userId());
            }
            return answer("token").header("X-Vc-User-Id", t.userId().toString()).header("X-Vc-Admin", "false")
                .header("X-Vc-Token-Id", t.tokenId().toString())
                .header("X-Vc-Scopes", String.join(" ", new TreeSet<>(t.scopes())))
                .build();
        }
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth instanceof SecondFactorPending pending) {
            return answer("second-factor-pending").header("X-Vc-User-Id", pending.userId().toString()).build();
        }
        if (request.getAttribute(RustSessionAuthenticationFilter.PENDING) instanceof java.util.UUID waiting) {
            return answer("second-factor-pending").header("X-Vc-User-Id", waiting.toString()).build();   // #1610 B
        }
        if (auth == null || auth instanceof AnonymousAuthenticationToken || !auth.isAuthenticated()
            || !(auth.getPrincipal() instanceof AuthenticatedUser user)) {
            return answer("anonymous").build();
        }
        if (PasswordChangeFilter.gated(user) && temporary.mustChange(user.userId())) {   // never a 42 session
            return passwordChangeRequired(user.userId());
        }
        boolean heldBack = request.getAttribute(AdminSecondFactorFilter.HELD_BACK) != null;
        java.time.Instant proof = RustSessionAuthenticationFilter.lastProof(request);     // #1188 (SD-2); #1610 B: Rust's too
        // #597 B1: the sign-in alone (a confirmation isn't one), how it was made, and which session this is, for the
        // routes that keep this browser signed in while ending the others; a Rust session's id is rs:<its hash>
        java.time.Instant signedIn = RustSessionAuthenticationFilter.authTime(request);
        String amr = RustSessionAuthenticationFilter.amr(request);
        String sessionId = RustSessionAuthenticationFilter.currentSessionId(request);
        return answer("session").header("X-Vc-User-Id", user.userId().toString())
            .header("X-Vc-Last-Proof", proof == null ? "" : Long.toString(proof.getEpochSecond()))
            .header("X-Vc-Auth-Time", signedIn == null ? "" : Long.toString(signedIn.getEpochSecond()))
            .header("X-Vc-Amr", amr == null ? "" : amr)
            .header("X-Vc-Session-Id", sessionId == null ? "" : sessionId)
            .header("X-Vc-Admin", Boolean.toString(user.admin()))
            .header("X-Vc-Admin-Held-Back", Boolean.toString(heldBack))
            .build();
    }

    /** #1081: nothing the Rust service serves is on the change screen's list (PasswordChangeFilter): it refuses all. */
    private static ResponseEntity<Void> passwordChangeRequired(java.util.UUID user) {
        return answer("password-change-required").header("X-Vc-User-Id", user.toString()).build();
    }

    private static ResponseEntity.BodyBuilder answer(String verdict) {
        return ResponseEntity.ok().header("X-Vc-Auth", verdict).header(HttpHeaders.CACHE_CONTROL, "no-store");
    }
}
