package pt.vclubroom.shared.security;

import io.swagger.v3.oas.annotations.Operation;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.shared.security.RateLimitProperties.Limit;

/**
 * The rate limits as they're applied (E64-S01), for the API docs' rate-limit guide: the numbers come from the same
 * configuration the limiter uses, so the guide never drifts. Public: SecurityConfig lets anyone call /api/public/**.
 */
@RestController
class PublicLimitsController {

    /** One bucket: that many requests at once, refilled at perHour an hour. */
    record RateLimitBucket(int burst, int perHour) {

        static RateLimitBucket of(Limit limit) {
            return new RateLimitBucket(limit.burst(), limit.perHour());
        }
    }

    /**
     * token: each token; tokenWrites: a token's changes (POST, PUT, PATCH, DELETE); user: all of one person's tokens
     * together; anonymous: /api/public per IP; sessionWrites, chatMessages, reports: a signed-in browser session's.
     */
    record RateLimits(RateLimitBucket token, RateLimitBucket tokenWrites, RateLimitBucket user, RateLimitBucket anonymous,
                      RateLimitBucket sessionWrites, RateLimitBucket chatMessages, RateLimitBucket reports) {
    }

    private final RateLimits limits;

    PublicLimitsController(RateLimitProperties properties) {
        this.limits = new RateLimits(RateLimitBucket.of(properties.token()), RateLimitBucket.of(properties.tokenWrites()),
            RateLimitBucket.of(properties.user()), RateLimitBucket.of(properties.anonymous()),
            RateLimitBucket.of(properties.sessionWrites()), RateLimitBucket.of(properties.chatMessages()),
            RateLimitBucket.of(properties.reports()));
    }

    @GetMapping("/api/public/limits")
    @Operation(summary = "The rate limits", description = "Each bucket allows `burst` requests at once and refills at `perHour` an "
        + "hour. Limited responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; past a limit, `429` "
        + "with code `RATE_LIMITED` and `Retry-After`.")
    RateLimits limits() {
        return limits;
    }
}
