package pt.vclubroom.identity.infrastructure.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.UrlPathHelper;
import pt.vclubroom.identity.infrastructure.security.RateLimiter.Bucket;
import pt.vclubroom.identity.infrastructure.security.RateLimiter.Decision;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.shared.security.RateLimitProperties;

/**
 * Applies the rate limits (E20-S03) to the requests that have buckets, with the RateLimit-* headers of the IETF draft,
 * and a 429 with Retry-After once a bucket is empty. Not a bean, like BearerTokenFilter.
 */
final class RateLimitFilter extends OncePerRequestFilter {

    private final RateLimiter limiter;
    private final TokenErrors errors;
    private final Function<HttpServletRequest, List<Bucket>> buckets;

    private RateLimitFilter(RateLimiter limiter, TokenErrors errors, Function<HttpServletRequest, List<Bucket>> buckets) {
        this.limiter = limiter;
        this.errors = errors;
        this.buckets = buckets;
    }

    /** Token requests: the token's bucket, its owner's, and the token's writes bucket for changes. */
    static RateLimitFilter forTokens(RateLimiter limiter, TokenErrors errors, RateLimitProperties limits) {
        return new RateLimitFilter(limiter, errors, request -> {
            Authentication auth = SecurityContextHolder.getContext().getAuthentication();
            if (!(auth instanceof TokenAuthentication token)) {
                return List.of();                                           // a CORS preflight
            }
            TokenPrincipal p = token.getPrincipal();
            boolean write = !HttpMethod.GET.matches(request.getMethod()) && !HttpMethod.HEAD.matches(request.getMethod());
            return write
                ? List.of(new Bucket("token:" + p.tokenId(), limits.token()), new Bucket("user:" + p.userId(), limits.user()),
                    new Bucket("token-writes:" + p.tokenId(), limits.tokenWrites()))
                : List.of(new Bucket("token:" + p.tokenId(), limits.token()), new Bucket("user:" + p.userId(), limits.user()));
        });
    }

    /**
     * Signed-in browsers (E25-S03): every change under /api counts against the person's session-writes bucket; sending
     * a chat message and filing a report also take from stricter buckets of their own. Reads are never limited here.
     */
    static RateLimitFilter forSessions(RateLimiter limiter, TokenErrors errors, RateLimitProperties limits) {
        return new RateLimitFilter(limiter, errors, request -> {
            boolean write = !HttpMethod.GET.matches(request.getMethod()) && !HttpMethod.HEAD.matches(request.getMethod())
                && !HttpMethod.OPTIONS.matches(request.getMethod());
            String path = routedPath(request);
            Authentication auth = SecurityContextHolder.getContext().getAuthentication();
            if (!write || !path.startsWith("/api/") || path.startsWith("/api/auth/") || auth == null
                || auth instanceof AnonymousAuthenticationToken || !(auth.getPrincipal() instanceof AuthenticatedUser user)) {
                return List.of();
            }
            List<Bucket> buckets = new ArrayList<>(List.of(new Bucket("session-writes:" + user.userId(), limits.sessionWrites())));
            if (HttpMethod.POST.matches(request.getMethod()) && CHAT_MESSAGE.matcher(path).matches()) {
                buckets.add(new Bucket("chat-messages:" + user.userId(), limits.chatMessages()));
            }
            if (HttpMethod.POST.matches(request.getMethod()) && path.equals("/api/reports")) {
                buckets.add(new Bucket("reports:" + user.userId(), limits.reports()));
            }
            return buckets;
        });
    }

    private static final Pattern CHAT_MESSAGE = Pattern.compile("/api/(channels/[^/]+|conversations/[^/]+|community/topics/[^/]+)/messages");   // E32-S02: community rooms too

    /**
     * The browser chain's one filter: anonymous visitors' /api/public per IP, and signed-in people's writes. One
     * instance, because Spring Security keeps one filter of a class per position in a chain.
     */
    static RateLimitFilter forBrowsers(RateLimiter limiter, TokenErrors errors, RateLimitProperties limits) {
        RateLimitFilter anonymous = forAnonymous(limiter, errors, limits);
        RateLimitFilter sessions = forSessions(limiter, errors, limits);
        return new RateLimitFilter(limiter, errors, request -> {
            List<Bucket> found = anonymous.buckets.apply(request);
            return found.isEmpty() ? sessions.buckets.apply(request) : found;
        });
    }

    /**
     * /api/public without logging in, per IP (the proxy passes the visitor's, application.yml server.request.header.forwarded.strategy).
     * Not from this machine: local development and the backend's own calls.
     */
    static RateLimitFilter forAnonymous(RateLimiter limiter, TokenErrors errors, RateLimitProperties limits) {
        return new RateLimitFilter(limiter, errors, request -> {
            Authentication auth = SecurityContextHolder.getContext().getAuthentication();
            boolean anonymous = auth == null || auth instanceof AnonymousAuthenticationToken;
            String path = routedPath(request);                              // without any forwarded prefix
            if (!anonymous || !path.startsWith("/api/public/") || isLoopback(request.getRemoteAddr())) {
                return List.of();
            }
            String recovery = recoveryBucket(path);
            if (recovery != null) {         // #1238: each form its own campus-sized bucket, refused while Redis is down
                String address = pt.vclubroom.shared.web.ClientAddress.key(request.getRemoteAddr());   // #1546: IPv6 by /64
                return List.of(new Bucket("ip:" + address, limits.anonymous(), true),
                    new Bucket(recovery + address, limits.passwordResets(), true));
            }
            return List.of(new Bucket("ip:" + pt.vclubroom.shared.web.ClientAddress.key(request.getRemoteAddr()), limits.anonymous()));
        });
    }

    /** The recovery form a public path belongs to, as its bucket's key prefix; null for any other path. */
    static String recoveryBucket(String path) {
        if (path.startsWith("/api/public/password-reset")) return "password-resets:";                  // E37-S03
        if (path.startsWith("/api/public/support/")) return "cant-log-in:";                            // E37-S06
        if (path.startsWith("/api/public/sign-in-link")) return "sign-in-link:";                       // #1221's links
        return null;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException {
        List<Bucket> mine = buckets.apply(request);
        if (mine.isEmpty()) {
            chain.doFilter(request, response);
            return;
        }
        Decision decision = limiter.take(mine);
        if (decision.limit() > 0) {                                         // 0: Redis was down, nothing checked
            response.setHeader("RateLimit-Limit", Long.toString(decision.limit()));
            response.setHeader("RateLimit-Remaining", Long.toString(decision.remaining()));
            response.setHeader("RateLimit-Reset", Long.toString(decision.resetSeconds()));
        }
        if (!decision.allowed()) {
            response.setHeader(HttpHeaders.RETRY_AFTER, Long.toString(decision.retryAfterSeconds()));
            errors.tooManyRequests(response, decision.retryAfterSeconds());
            return;
        }
        chain.doFilter(request, response);
    }

    /**
     * The path Spring MVC routes on: percent-decoded, without the context path (or a forwarded prefix). The raw
     * request URI would let "/api/%70ublic/…" or "/api/report%73" reach the same endpoint outside its bucket.
     */
    private static String routedPath(HttpServletRequest request) {
        return UrlPathHelper.defaultInstance.getPathWithinApplication(request);
    }

    /** The servlet container gives a literal address: no lookup needed. */
    private static boolean isLoopback(String address) {
        return address.startsWith("127.") || address.equals("::1") || address.equals("0:0:0:0:0:0:0:1");
    }
}
