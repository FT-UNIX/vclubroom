package pt.vclubroom.identity.infrastructure.security;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** #1081: whether someone still signs in with a temporary password (E37-S06), asked on each of their requests. */
@Component
public class TemporaryPasswords {

    private final JdbcTemplate jdbc;

    TemporaryPasswords(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean mustChange(UUID userId) {
        return Boolean.TRUE.equals(jdbc.query("select password_must_change from identity.users where id = ?",
            rs -> rs.next() ? rs.getBoolean(1) : null, userId));
    }
}
