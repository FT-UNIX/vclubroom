package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.security.crypto.password.PasswordEncoder;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** Same annotations as ClubroomApplicationTests, so Spring reuses its cached context and containers. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AdminBootstrapTests {

    @Autowired
    UserRepository users;

    @Autowired
    PasswordEncoder passwordEncoder;

    @Autowired
    Clock clock;

    @Autowired
    org.springframework.transaction.support.TransactionTemplate tx;

    @Autowired
    org.springframework.jdbc.core.JdbcTemplate jdbc;

    /** Runs as on a first start: no admin anywhere (other tests' admins are set aside, then rolled back). */
    private void onAFreshSystem(Runnable then) {
        tx.executeWithoutResult(status -> {
            jdbc.update("update identity.users set platform_role = 'USER' where platform_role = 'ADMIN'");
            then.run();
            status.setRollbackOnly();
        });
    }

    @Test
    void createsTheLocalAdminOnceAndNeverResetsItsPassword() {
        String login = "bootstrap-" + UUID.randomUUID().toString().substring(0, 8);
        onAFreshSystem(() -> {
            bootstrap(login, "first-password");
            User admin = users.findLocalByLogin(login).orElseThrow();
            assertThat(admin.isAdmin()).isTrue();
            assertThat(passwordEncoder.matches("first-password", admin.passwordHash())).isTrue();

            bootstrap(login, "changed-in-env-later");   // next start with another password in .env
            assertThat(passwordEncoder.matches("first-password",
                users.findLocalByLogin(login).orElseThrow().passwordHash())).isTrue();
        });
    }

    /** #1338: the example password, or a short one, creates nothing, even on a fresh system. */
    @Test
    void refusesTheExampleOrAShortPassword() {
        onAFreshSystem(() -> {
            String login = "bootstrap-" + UUID.randomUUID().toString().substring(0, 8);
            bootstrap(login, AdminBootstrap.EXAMPLE_PASSWORD);
            bootstrap(login, "short");
            assertThat(users.findLocalByLogin(login)).isEmpty();
        });
    }

    /** #1338: an installed system (an admin exists, under any login) gets no new admin, whatever .env says. */
    @Test
    void anInstalledSystemGetsNoNewAdmin() {
        String other = "already-" + UUID.randomUUID().toString().substring(0, 8);
        users.save(User.createLocal(other, "Existing Admin", null, passwordEncoder.encode("an-existing-password"),
            pt.vclubroom.identity.api.PlatformRole.ADMIN, clock.instant()));
        String login = "bootstrap-" + UUID.randomUUID().toString().substring(0, 8);
        bootstrap(login, "a-strong-password-1");
        assertThat(users.findLocalByLogin(login)).isEmpty();
    }

    @Test
    void doesNothingWithoutCredentials() {
        long before = users.count();
        bootstrap("", "");
        assertThat(users.count()).isEqualTo(before);
    }

    /** #1338: an account that kept the example password is named in an error at every start; nothing changes. */
    @Test
    @org.junit.jupiter.api.extension.ExtendWith(org.springframework.boot.test.system.OutputCaptureExtension.class)
    void anAdminStillOnTheExamplePasswordIsAnnounced(org.springframework.boot.test.system.CapturedOutput output) {
        String login = "kept-" + UUID.randomUUID().toString().substring(0, 8);
        User kept = users.save(User.createLocal(login, "Old Admin", null, passwordEncoder.encode(AdminBootstrap.EXAMPLE_PASSWORD),
            pt.vclubroom.identity.api.PlatformRole.ADMIN, clock.instant()));
        String hash = kept.passwordHash();
        bootstrap(login, "");
        assertThat(output.getAll()).contains("The bootstrap admin (" + login + ") still uses the example password: change it now.");
        assertThat(users.findLocalByLogin(login).orElseThrow().passwordHash()).isEqualTo(hash);
    }

    private void bootstrap(String username, String password) {
        new AdminBootstrap(users, passwordEncoder, new IdentityProperties(null, username, password), clock).run(null);
    }
}
