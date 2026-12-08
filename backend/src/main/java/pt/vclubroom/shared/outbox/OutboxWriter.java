package pt.vclubroom.shared.outbox;

import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * Raises an event for the Rust backend (E61-S03): a row in outbox.messages, written in the caller's transaction, so
 * it exists exactly when the change does. The Rust service delivers it after the commit, at least once
 * (backend-rs/ARCHITECTURE.md §8).
 */
@Component
public class OutboxWriter {

    private final NamedParameterJdbcTemplate jdbc;
    private final ObjectMapper json;

    OutboxWriter(NamedParameterJdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /** The row's id, which the Rust handler receives. Only inside a transaction: an event without its change is a bug. */
    @Transactional(propagation = Propagation.MANDATORY)
    public UUID forRust(String kind, Object payload) {
        UUID id = UUID.randomUUID();
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'rust', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", id).addValue("kind", kind).addValue("payload", json.writeValueAsString(payload)));
        return id;
    }
}
