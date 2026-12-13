package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.crypto.password.PasswordEncoder;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.InvalidRequestException;

/** F369-6 (SD-2b): confirming it's you takes what a login takes. */
class IdentityConfirmationTests {

    static final Instant NOW = Instant.parse("2026-12-13T14:00:00Z");

    final UserRepository users = mock(UserRepository.class);
    final PasswordEncoder passwords = mock(PasswordEncoder.class);
    final TwoFactorService twoFactor = mock(TwoFactorService.class);
    IdentityConfirmation confirmation;

    @BeforeEach
    void setUp() {
        when(passwords.matches(eq("right"), any())).thenReturn(true);
        doThrow(new InvalidRequestException("TWO_FACTOR_CODE_WRONG", "wrong")).when(twoFactor)
            .confirmIdentity(any(), eq("000000"));
        var redis = mock(org.springframework.data.redis.core.StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        var values = (org.springframework.data.redis.core.ValueOperations<String, String>) mock(
            org.springframework.data.redis.core.ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.increment(any())).thenReturn(1L);
        confirmation = new IdentityConfirmation(users, new PasswordCheck(redis, passwords), twoFactor, Clock.fixed(NOW, ZoneOffset.UTC),
            mock(ApplicationEventPublisher.class));
    }

    private UUID account(boolean password, boolean twoFactorOn) {
        User u = User.createLocal("u" + UUID.randomUUID().toString().substring(0, 8), "U", null,
            password ? "{bcrypt}hash" : null, PlatformRole.USER, NOW);
        when(users.findById(u.id())).thenReturn(Optional.of(u));
        when(twoFactor.isOn(u.id())).thenReturn(twoFactorOn);
        return u.id();
    }

    private static void code(Throwable t, String code) {
        org.assertj.core.api.Assertions.assertThat(t).isInstanceOf(pt.vclubroom.shared.error.DomainException.class);
        org.assertj.core.api.Assertions.assertThat(((pt.vclubroom.shared.error.DomainException) t).code()).isEqualTo(code);
    }

    @Test
    void withTwoFactorOnAPasswordAloneIsRefused() {
        UUID me = account(true, true);
        assertThatThrownBy(() -> confirmation.confirm(me, "right", null, null)).satisfies(t -> code(t, "PROOF_REQUIRED"));
        verify(twoFactor, never()).confirmIdentity(any(), any());
    }

    @Test
    void withTwoFactorOnACodeAloneIsRefused() {
        UUID me = account(true, true);
        assertThatThrownBy(() -> confirmation.confirm(me, null, "123456", null)).satisfies(t -> code(t, "PROOF_REQUIRED"));
        verify(twoFactor, never()).confirmIdentity(any(), any());
    }

    @Test
    void withTwoFactorOnThePasswordAndTheCodeConfirm() {
        UUID me = account(true, true);
        assertThatCode(() -> confirmation.confirm(me, "right", "123456", null)).doesNotThrowAnyException();
        verify(twoFactor).confirmIdentity(me, "123456");
        assertThatThrownBy(() -> confirmation.confirm(me, "right", "000000", null))
            .satisfies(t -> code(t, "TWO_FACTOR_CODE_WRONG"));
    }

    @Test
    void withTwoFactorOffThePasswordConfirms() {
        UUID me = account(true, false);
        assertThatCode(() -> confirmation.confirm(me, "right", null, null)).doesNotThrowAnyException();
        assertThatThrownBy(() -> confirmation.confirm(me, null, "123456", null)).satisfies(t -> code(t, "PROOF_REQUIRED"));
        assertThatThrownBy(() -> confirmation.confirm(me, "wrong", null, null)).satisfies(t -> code(t, "PASSWORD_WRONG"));
    }

    @Test
    void fortyTwoOnlyWithoutTwoFactorLogsInWithFortyTwoAgain() {
        UUID me = account(false, false);
        assertThatThrownBy(() -> confirmation.confirm(me, "anything", "123456", null))
            .satisfies(t -> code(t, "PROOF_REQUIRED"))
            .hasMessage("Log in with 42 again to confirm it's you.");
    }

    @Test
    void fortyTwoOnlyWithTwoFactorTakesARecent42LoginAndTheCode() {
        UUID me = account(false, true);
        assertThatCode(() -> confirmation.confirm(me, null, "123456", NOW.minus(Duration.ofMinutes(3))))
            .doesNotThrowAnyException();
        assertThatThrownBy(() -> confirmation.confirm(me, null, "123456", NOW.minus(Duration.ofMinutes(11))))
            .satisfies(t -> code(t, "PROOF_REQUIRED"))
            .hasMessage("Log in with 42 again, then enter a two-factor code.");
        assertThatThrownBy(() -> confirmation.confirm(me, null, null, NOW)).satisfies(t -> code(t, "PROOF_REQUIRED"));
    }
}
