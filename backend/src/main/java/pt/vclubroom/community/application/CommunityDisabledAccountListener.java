package pt.vclubroom.community.application;

import java.sql.Timestamp;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;

/**
 * #1215 (MO-4): "Also remove their posts" reaches the Community: their posts, replies and room messages since the
 * chosen time are removed by the admin who disabled them (no notice: the account is disabled). Their moderator role
 * stops counting on its own, as moderatorIds keeps only active accounts.
 */
@Component
class CommunityDisabledAccountListener {

    private final JdbcTemplate jdbc;

    CommunityDisabledAccountListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        if (e.removePostsSince() == null) {
            return;
        }
        Timestamp at = Timestamp.from(e.at());
        Timestamp since = Timestamp.from(e.removePostsSince());
        jdbc.update("update community.posts set hidden_at = ?, hidden_by = ? where author_id = ? and created_at >= ? and hidden_at is null",
            at, e.by(), e.userId(), since);
        jdbc.update("""
            update community.room_messages set hidden_at = ?, hidden_by = ?
            where author_id = ? and created_at >= ? and hidden_at is null""", at, e.by(), e.userId(), since);
    }
}
