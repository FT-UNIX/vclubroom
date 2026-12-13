package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;
import pt.vclubroom.shared.security.RateLimitProperties.Limit;

/** #1238 (PF-12, R8F-18): with Redis down, recovery is refused for a minute; everything else is let through. */
class RateLimiterFailClosedTests {

    @Test
    @SuppressWarnings("unchecked")
    void recoveryFailsClosedWhenRedisIsDown() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.execute(any(RedisScript.class), anyList(), any(Object[].class)))
            .thenThrow(new RedisConnectionFailureException("down"));
        RateLimiter limiter = new RateLimiter(redis, Clock.systemUTC());
        Limit limit = new Limit(20, 200);

        var open = limiter.take(List.of(new RateLimiter.Bucket("ip:x", limit)));
        assertThat(open.allowed()).isTrue();

        var closed = limiter.take(List.of(new RateLimiter.Bucket("ip:x", limit, true)));
        assertThat(closed.allowed()).isFalse();
        assertThat(closed.retryAfterSeconds()).isEqualTo(RateLimiter.CLOSED_RETRY_SECONDS);
    }
}
