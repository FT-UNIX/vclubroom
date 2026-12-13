package pt.vclubroom.identity.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** #1238: each recovery form has its own bucket, so one form's traffic never blocks another. */
class RateLimitFilterRecoveryTests {

    @Test
    void eachRecoveryFormHasItsOwnBucket() {
        assertThat(RateLimitFilter.recoveryBucket("/api/public/password-reset/request")).isEqualTo("password-resets:");
        assertThat(RateLimitFilter.recoveryBucket("/api/public/support/cant-log-in")).isEqualTo("cant-log-in:");
        assertThat(RateLimitFilter.recoveryBucket("/api/public/sign-in-link")).isEqualTo("sign-in-link:");
        assertThat(RateLimitFilter.recoveryBucket("/api/public/sign-in-link/preview")).isEqualTo("sign-in-link:");
        assertThat(RateLimitFilter.recoveryBucket("/api/public/invites/abc")).isNull();
    }
}
