package pt.vclubroom.notification.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/** E37-S04: notifications, preferences and push devices (the account that stays keeps its own choices and settings). */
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
        m.move("notification.push_subscriptions", "user_id");
        return List.of(MergeCount.of("NOTIFICATIONS", notifications));
    }
}
