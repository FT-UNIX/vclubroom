package pt.vclubroom.membership.application;

import java.sql.Timestamp;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDeleted;

/**
 * #1226 (U-93 A): a deleted account leaves every club, with its roles, and its waiting requests go; its posts and
 * messages stay, as "Deleted account". A club it alone owned is left without an owner, which Needs you shows (AR-2), as
 * the runbook's first step settles who takes over.
 */
@Component("membershipAccountDeletionListener")   // one per module: the class names match
class AccountDeletionListener {

    private final JdbcTemplate jdbc;

    AccountDeletionListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDeleted e) {
        Timestamp at = Timestamp.from(e.at());
        jdbc.update("""
            delete from membership.membership_roles where membership_id in (
                select id from membership.memberships where user_id = ? and status = 'ACTIVE')""", e.userId());
        jdbc.update("update membership.memberships set status = 'LEFT', ended_at = ? where user_id = ? and status = 'ACTIVE'",
            at, e.userId());
        jdbc.update("update membership.join_requests set status = 'CANCELLED' where user_id = ? and status = 'PENDING'", e.userId());
    }
}
