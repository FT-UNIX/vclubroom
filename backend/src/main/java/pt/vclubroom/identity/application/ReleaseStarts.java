package pt.vclubroom.identity.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * #1610 (U-321): when each release line (major.minor of APP_VERSION, "v1.5.2" → "1.5") first started anywhere, written
 * once at startup by whichever process gets there first (the Rust services write the same row). "local" and other
 * non-release versions record nothing.
 */
@Component
public class ReleaseStarts implements ApplicationRunner {

    private static final Pattern VERSION = Pattern.compile("^v(\\d+)\\.(\\d+)\\.\\d+$");

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final String version;
    private final Map<String, Instant> known = new ConcurrentHashMap<>();

    public ReleaseStarts(JdbcTemplate jdbc, Clock clock, @Value("${APP_VERSION:local}") String version) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.version = version;
    }

    /** "1.5" for "v1.5.2"; null for anything that isn't a release. */
    public static String line(String version) {
        Matcher m = version == null ? null : VERSION.matcher(version.strip());
        return m != null && m.matches() ? m.group(1) + "." + m.group(2) : null;
    }

    @Override
    public void run(ApplicationArguments args) {
        String release = line(version);
        if (release != null) {
            jdbc.update("insert into identity.release_starts (release, first_started_at) values (?, ?) on conflict do nothing",
                release, Timestamp.from(clock.instant()));
        }
    }

    /** When this release line first started, if it has. Kept once known: it never changes. */
    public Optional<Instant> firstStarted(String release) {
        Instant at = known.get(release);
        if (at == null) {
            at = jdbc.query("select first_started_at from identity.release_starts where release = ?",
                rs -> rs.next() ? rs.getTimestamp(1).toInstant() : null, release);
            if (at != null) {
                known.put(release, at);
            }
        }
        return Optional.ofNullable(at);
    }
}
