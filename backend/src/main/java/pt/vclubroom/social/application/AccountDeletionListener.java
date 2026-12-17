package pt.vclubroom.social.application;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDeleted;

/**
 * #1226 (U-93 A): a deleted account is nobody's friend and follows no one: friendships, requests, follows, its status,
 * settings and look, and what it did in the feed go. Posts and messages stay, as "Deleted account".
 */
@Component("socialAccountDeletionListener")   // one per module: the class names match
class AccountDeletionListener {

    private final JdbcTemplate jdbc;

    AccountDeletionListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDeleted e) {
        jdbc.update("delete from social.friendships where user_a = ? or user_b = ?", e.userId(), e.userId());
        jdbc.update("delete from social.friend_requests where sender_id = ? or recipient_id = ?", e.userId(), e.userId());
        jdbc.update("delete from social.follows where follower_id = ? or followee_id = ?", e.userId(), e.userId());
        for (String table : new String[] {"settings", "statuses", "profile_looks", "follow_privacy"}) {
            jdbc.update("delete from social." + table + " where user_id = ?", e.userId());
        }
        jdbc.update("delete from social.activities where actor_id = ?", e.userId());
    }
}
