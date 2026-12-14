package pt.vclubroom.identity.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/**
 * E37-S04, inside identity: blocks are a union (nobody either account blocked, or who blocked either, sees the other);
 * apps registered move; the merged-in account's tokens and app sign-ins stop working; its second factor moves only
 * when the account that stays has none. The users rows themselves are AccountMergeService's.
 */
@Component
class IdentityMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;
    private final TwoFactorService twoFactor;

    IdentityMergeStep(JdbcTemplate jdbc, TwoFactorService twoFactor) {
        this.jdbc = jdbc;
        this.twoFactor = twoFactor;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        m.movePair("identity.blocks", "blocker_id", "blocked_id");
        int apps = m.move("identity.oauth_apps", "owner_id");
        int tokens = jdbc.update("delete from identity.personal_access_tokens where user_id = ?", from);
        jdbc.update("delete from public.oauth2_authorization where principal_name = ?", from.toString());
        jdbc.update("delete from public.oauth2_authorization_consent where principal_name = ?", from.toString());
        jdbc.update("delete from identity.password_resets where user_id = ?", from);
        jdbc.update("delete from identity.two_factor_lockouts where user_id = ?", from);
        boolean keepHasSecondFactor = jdbc.queryForObject(
            "select count(*) from identity.two_factor where user_id = ? and confirmed_at is not null", Integer.class, into) > 0;
        int secondFactor = 0;
        if (keepHasSecondFactor) {
            jdbc.update("delete from identity.two_factor_recovery_codes where user_id = ?", from);
            jdbc.update("delete from identity.two_factor where user_id = ?", from);
        } else if (jdbc.queryForObject("select count(*) from identity.two_factor where user_id = ? and confirmed_at is not null",
                       Integer.class, from) > 0) {
            jdbc.update("delete from identity.two_factor_recovery_codes where user_id = ?", into);
            jdbc.update("delete from identity.two_factor where user_id = ?", into);
            twoFactor.moveTo(from, into);                               // re-sealed for the kept account (#1458)
            m.move("identity.two_factor_recovery_codes", "user_id");    // hashes of the codes: they move as they are
            secondFactor = 1;
        } else {
            jdbc.update("delete from identity.two_factor_recovery_codes where user_id = ?", from);
            jdbc.update("delete from identity.two_factor where user_id = ?", from);
        }
        return List.of(MergeCount.of("APPS", apps), MergeCount.of("TOKENS_REVOKED", tokens), MergeCount.of("TWO_FACTOR", secondFactor));
    }
}
