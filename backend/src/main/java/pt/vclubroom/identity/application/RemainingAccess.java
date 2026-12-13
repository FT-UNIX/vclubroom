package pt.vclubroom.identity.application;

import java.time.Clock;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * #1332 (SF-3): what can still act as someone after their password changes. Tokens and allowed apps survive a new
 * password on purpose (scripts and apps keep working), so the person is told about them instead.
 */
@Component
public class RemainingAccess {

    /** Tokens that still work and apps still allowed in; zero for neither. */
    public record AccessLeft(int tokens, int apps) {

        public static final AccessLeft NONE = new AccessLeft(0, 0);

        public boolean any() {
            return tokens > 0 || apps > 0;
        }
    }

    private final JdbcTemplate jdbc;
    private final Clock clock;

    RemainingAccess(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public AccessLeft of(UUID userId) {
        Integer tokens = jdbc.queryForObject("""
            select count(*) from identity.personal_access_tokens
            where user_id = ? and revoked_at is null and (expires_at is null or expires_at > ?)""",
            Integer.class, userId, java.sql.Timestamp.from(clock.instant()));
        Integer apps = jdbc.queryForObject("""
            select count(distinct registered_client_id) from public.oauth2_authorization_consent where principal_name = ?""",
            Integer.class, userId.toString());
        return new AccessLeft(tokens == null ? 0 : tokens, apps == null ? 0 : apps);
    }
}
