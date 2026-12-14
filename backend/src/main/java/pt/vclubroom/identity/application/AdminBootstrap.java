package pt.vclubroom.identity.application;

import java.time.Clock;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * Creates the bootstrap local admin once, if APP_BOOTSTRAP_ADMIN_USERNAME/PASSWORD are set (R-09). It fails closed
 * (#1338): nothing is created on a system that has an admin already, nor with .env.example's password or one shorter
 * than the minimum; it logs why and leaves it to the operator.
 */
@Component
class AdminBootstrap implements ApplicationRunner {

    /** .env.example's bootstrap password. */
    static final String EXAMPLE_PASSWORD = "change-me-admin";
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(AdminBootstrap.class);

    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final IdentityProperties properties;
    private final Clock clock;
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(AdminBootstrap.class);
    /** .env.example's value before #1338: anyone who read the repository knows it. */
    static final String EXAMPLE_PASSWORD = "change-me-admin";

    AdminBootstrap(UserRepository users, PasswordEncoder passwordEncoder, IdentityProperties properties, Clock clock) {
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.properties = properties;
        this.clock = clock;
    }

    /**
     * #1338: an install that kept .env.example's old pair says so at every start, changing nothing: the bootstrap
     * account still opens with the public example password.
     */
    void warnIfStillTheExample(String login) {
        users.findLocalByLogin(login).filter(u -> u.passwordHash() != null)
            .filter(u -> passwordEncoder.matches(EXAMPLE_PASSWORD, u.passwordHash()))
            .ifPresent(u -> log.error("The bootstrap admin ({}) still uses the example password: change it now.", login));
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        String username = properties.bootstrapLocalUsername();
        String password = properties.bootstrapLocalPassword();
        warnIfStillTheExample(username == null || username.isBlank() ? "admin" : username);
        if (username == null || username.isBlank() || password == null || password.isBlank()) {
            return;
        }
        if (EXAMPLE_PASSWORD.equals(password)) {
            // #1338 (FA-1): every start says so, until .env has a password of its own.
            log.error("APP_BOOTSTRAP_ADMIN_PASSWORD is still the example value from .env.example: choose your own");
        }
        if (users.existsByLoginIgnoreCase(username)) {
            return;   // created on an earlier start; changing the env var later does not reset the password
        }
        if (users.existsByPlatformRole(PlatformRole.ADMIN)) {
            return;   // #1338: an installed system has its admins; the bootstrap is for the very first start only
        }
        if (EXAMPLE_PASSWORD.equals(password) || password.length() < LocalAccountService.MIN_PASSWORD) {
            log.error("APP_BOOTSTRAP_ADMIN_PASSWORD is the example value or shorter than {} characters: no admin was created. "
                + "Set a strong one in .env and restart.", LocalAccountService.MIN_PASSWORD);
            return;
        }
        User admin = User.createLocal(username, "Administrator", null,
            passwordEncoder.encode(password), PlatformRole.ADMIN, clock.instant());
        admin.startAdminSetup();   // #1338 (FR-E1): their own name, email and password first, then two-factor login
        users.save(admin);
    }
}
