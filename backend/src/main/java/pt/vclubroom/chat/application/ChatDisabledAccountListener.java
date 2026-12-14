package pt.vclubroom.chat.application;

import java.sql.Timestamp;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;

/** #1215 (MO-4): "Also remove their posts" reaches club chat: their messages since the chosen time are deleted. */
@Component
class ChatDisabledAccountListener {

    private final JdbcTemplate jdbc;

    ChatDisabledAccountListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        if (e.removePostsSince() == null) {
            return;
        }
        jdbc.update("""
            update chat.messages set deleted_at = ?, deleted_by = ?
            where author_id = ? and created_at >= ? and deleted_at is null""",
            Timestamp.from(e.at()), e.by(), e.userId(), Timestamp.from(e.removePostsSince()));
    }
}
