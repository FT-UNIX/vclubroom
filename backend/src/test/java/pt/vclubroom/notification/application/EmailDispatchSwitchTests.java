package pt.vclubroom.notification.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.notification.persistence.NotificationRepository;

/**
 * #1715 (EM-5): where Rust's mail role sends the email outbox, Java's job must not claim it too, or a person gets
 * Java's words (no security footer, an offer to turn off security emails) for half of their emails. With
 * {@code app.mail.dispatch=false} (compose.prod.yaml) the job doesn't exist, and it is the only Java code that claims
 * the outbox or sends an email (the only user of {@link EmailSender}). Missing or true, Java sends, as on a machine
 * without backend-rs.
 */
class EmailDispatchSwitchTests {

    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withPropertyValues("app.public-url=https://clubroom.test/", "app.mail.support-from=Support <s@clubroom.test>")
            .withBean(NotificationRepository.class, () -> mock(NotificationRepository.class))
            .withBean(UserDirectory.class, () -> mock(UserDirectory.class))
            .withBean(EmailSender.class, () -> mock(EmailSender.class))
            .withBean(Clock.class, Clock::systemUTC)
            .withUserConfiguration(EmailDispatchJob.class);

    @Test
    void offJavaClaimsNothing() {
        context.withPropertyValues("app.mail.dispatch=false")
                .run(c -> assertThat(c).hasNotFailed().doesNotHaveBean(EmailDispatchJob.class));
    }

    @Test
    void onOrUnsetJavaSends() {
        context.run(c -> assertThat(c).hasSingleBean(EmailDispatchJob.class));
        context.withPropertyValues("app.mail.dispatch=true").run(c -> assertThat(c).hasSingleBean(EmailDispatchJob.class));
    }
}
