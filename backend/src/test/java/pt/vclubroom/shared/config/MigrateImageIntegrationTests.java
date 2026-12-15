package pt.vclubroom.shared.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.Network;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.startupcheck.OneShotStartupCheckStrategy;
import org.testcontainers.utility.DockerImageName;
import pt.vclubroom.TestcontainersConfiguration;

/**
 * #1604: the migrate image (deploy/migrate) migrates as Java's Flyway does. Its settings (deploy/flyway.toml) are the
 * ones Java's Flyway runs with, and, given the image (MIGRATE_IMAGE, which CI builds; skipped without it), it makes the
 * same schema on an empty database as Java's Flyway made on this test context's, with the same migrations and checksums.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class MigrateImageIntegrationTests {

    private static final Path TOML = Path.of("..", "deploy", "flyway.toml");

    @Autowired
    Flyway flyway;

    @Autowired
    PostgreSQLContainer<?> postgres;

    @Test
    void theMigrateImageHasJavasFlywaySettings() throws Exception {
        Map<String, String> toml = settings(Files.readAllLines(TOML));
        var java = flyway.getConfiguration();
        assertThat(list(toml.get("schemas"))).containsExactly(java.getSchemas());
        assertThat(toml).containsEntry("createSchemas", String.valueOf(java.isCreateSchemas()))
            .containsEntry("defaultSchema", "\"" + java.getDefaultSchema() + "\"")
            .containsEntry("table", "\"" + java.getTable() + "\"")
            .containsEntry("validateOnMigrate", String.valueOf(java.isValidateOnMigrate()))
            .containsEntry("outOfOrder", String.valueOf(java.isOutOfOrder()))
            .containsEntry("baselineOnMigrate", String.valueOf(java.isBaselineOnMigrate()))
            .containsEntry("cleanDisabled", String.valueOf(java.isCleanDisabled()));
        // the same files: Java's classpath:db/migration is backend/src/main/resources/db/migration, which the image copies
        assertThat(Arrays.stream(java.getLocations()).map(Object::toString)).containsExactly("classpath:db/migration");
        assertThat(Files.readString(Path.of("..", "deploy", "migrate", "Dockerfile")))
            .contains("COPY backend/src/main/resources/db/migration /flyway/sql");
        assertThat(list(toml.get("locations"))).containsExactly("filesystem:/flyway/sql");
    }

    @Test
    void theMigrateImageMakesJavasSchema() throws Exception {
        String image = System.getenv("MIGRATE_IMAGE");
        assumeTrue(image != null && !image.isBlank(), "MIGRATE_IMAGE names the image to check (CI builds it)");
        try (Network network = Network.newNetwork();
             PostgreSQLContainer<?> empty = new PostgreSQLContainer<>(DockerImageName.parse("postgres:17-alpine"))
                 .withNetwork(network).withNetworkAliases("db")
                 .withUsername(postgres.getUsername()).withPassword(postgres.getPassword())
                 .withDatabaseName(postgres.getDatabaseName())) {
            empty.start();
            try (GenericContainer<?> migrate = new GenericContainer<>(DockerImageName.parse(image)).withNetwork(network)
                     .withEnv("FLYWAY_URL", "jdbc:postgresql://db:5432/" + empty.getDatabaseName())
                     .withEnv("FLYWAY_USER", empty.getUsername()).withEnv("FLYWAY_PASSWORD", empty.getPassword())
                     .withCommand("migrate")
                     .withStartupCheckStrategy(new OneShotStartupCheckStrategy().withTimeout(Duration.ofMinutes(3)))) {
                migrate.start();
            }
            assertThat(sql(empty, "select version || ' ' || checksum from flyway_schema_history where success order by installed_rank"))
                .isEqualTo(sql(postgres, "select version || ' ' || checksum from flyway_schema_history where success order by installed_rank"));
            assertThat(schema(empty)).isEqualTo(schema(postgres));
        }
    }

    /** `key = value` lines of a flat TOML file, every section together (Flyway's keys don't repeat). */
    private static Map<String, String> settings(List<String> lines) {
        var out = new LinkedHashMap<String, String>();
        for (String line : lines) {
            String l = line.strip();
            int eq = l.indexOf(" = ");
            if (!l.startsWith("#") && !l.startsWith("[") && eq > 0) {
                out.put(l.substring(0, eq).strip(), l.substring(eq + 3).strip());
            }
        }
        return out;
    }

    private static List<String> list(String toml) {
        return Arrays.stream(toml.replaceAll("^\\[|]$", "").split(",")).map(s -> s.strip().replace("\"", "")).toList();
    }

    private static String sql(PostgreSQLContainer<?> db, String query) throws Exception {
        var r = db.execInContainer("psql", "-U", db.getUsername(), "-d", db.getDatabaseName(), "-tAc", query);
        assertThat(r.getExitCode()).as(r.getStderr()).isZero();
        return r.getStdout();
    }

    /** pg_dump's schema, without its comments and the per-run \restrict token. */
    private static String schema(PostgreSQLContainer<?> db) throws Exception {
        var r = db.execInContainer("pg_dump", "--schema-only", "-U", db.getUsername(), db.getDatabaseName());
        assertThat(r.getExitCode()).as(r.getStderr()).isZero();
        return r.getStdout().lines()
            .filter(l -> !l.startsWith("--") && !l.startsWith("\\restrict") && !l.startsWith("\\unrestrict") && !l.isBlank())
            .collect(Collectors.joining("\n"));
    }
}
