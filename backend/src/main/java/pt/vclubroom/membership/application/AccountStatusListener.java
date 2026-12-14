package pt.vclubroom.membership.application;

import java.sql.Timestamp;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.events.AccountDisabled;
import pt.vclubroom.identity.events.AccountEnabled;

/**
 * #1215 (MO-4): a disabled account's club roles stop counting (it's no holder of a permission and no owner, so its
 * clubs can show as ownerless), and the invite links it made are revoked. Enabling it brings the roles back; revoked
 * links stay revoked.
 */
@Component
class AccountStatusListener {

    private final JdbcTemplate jdbc;

    AccountStatusListener(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @ApplicationModuleListener
    void on(AccountDisabled e) {
        jdbc.update("insert into membership.disabled_accounts (user_id, disabled_at) values (?, ?) on conflict do nothing",
            e.userId(), Timestamp.from(e.at()));
        jdbc.update("update membership.invite_links set revoked_at = ? where created_by = ? and revoked_at is null",
            Timestamp.from(e.at()), e.userId());
        // #1253 (R9H-4): ownership invitations they sent stop too, as when an owner steps down (#1173)
        jdbc.update("""
            update membership.ownership_invitations set status = 'EXPIRED', responded_at = ?, version = version + 1
            where invited_by = ? and status = 'PENDING'""", Timestamp.from(e.at()), e.userId());
    }

    @ApplicationModuleListener
    void on(AccountEnabled e) {
        jdbc.update("delete from membership.disabled_accounts where user_id = ?", e.userId());
    }
}
