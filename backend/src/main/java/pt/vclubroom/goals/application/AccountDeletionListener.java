package pt.vclubroom.goals.application;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDeleted;

/** #1226 (U-93 A): a deleted account is in no goal any more; what the goals themselves say stays. */
@Component("goalsAccountDeletionListener")   // one per module: the class names match
class AccountDeletionListener {

    private final JdbcTemplate jdbc;

    AccountDeletionListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDeleted e) {
        jdbc.update("delete from goals.joins where user_id = ?", e.userId());
    }
}
