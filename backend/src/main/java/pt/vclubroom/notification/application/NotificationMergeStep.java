package pt.vclubroom.notification.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/**
 * E37-S04: notifications and preferences (the account that stays keeps its own choices and settings). The merged
 * account's push devices are dropped, not moved: a browser signed in to it would get the kept account's notices.
 */
@Component
class NotificationMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    NotificationMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        int notifications = m.moveDistinct("notification.notifications", "recipient_id", null, "dedup_key");
        m.moveDistinct("notification.preferences", "user_id", null, "type");
        m.moveDistinct("notification.settings", "user_id", null);
        jdbc.update("delete from notification.push_subscriptions where user_id = ?", from);
        return List.of(MergeCount.of("NOTIFICATIONS", notifications));
    }
}
