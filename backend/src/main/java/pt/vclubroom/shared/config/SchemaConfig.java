package pt.vclubroom.shared.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * #1604 (Java-off step 1): in production the database is migrated before the backends start, by the migrate image
 * (deploy/migrate, run by deploy/deploy.sh), so Java only checks the schema is what its migrations make: with
 * {@code app.schema.migrate=false} (APP_SCHEMA_MIGRATE), a schema that's behind or different stops the start, as a
 * failed migration would. Everywhere else (tests, development) Java still migrates, as before.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "app.schema.migrate", havingValue = "false")
class SchemaConfig {

    private static final Logger log = LoggerFactory.getLogger(SchemaConfig.class);

    @Bean
    FlywayMigrationStrategy validateOnly() {
        return flyway -> {
            flyway.validate();
            log.info("The database schema is at version {}: migrated outside Java (app.schema.migrate=false)",
                flyway.info().current() == null ? "none" : flyway.info().current().getVersion());
        };
    }
}
