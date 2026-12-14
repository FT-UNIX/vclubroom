package pt.vclubroom.calendar.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/** E37-S04: events made and RSVPs (one per event: the account that stays keeps its own); the merged-in calendar link ends. */
@Component
class CalendarMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    CalendarMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        m.move("calendar.events", "created_by");
        int rsvps = m.moveDistinct("calendar.rsvps", "user_id", null, "event_id");
        // #1114: the merged-in account's calendar link ends; moved, whoever held it would read the kept account's
        // calendar. The kept account keeps its own; the person makes a new one if it had none.
        jdbc.update("delete from calendar.feed_tokens where user_id = ?", from);
        return List.of(MergeCount.of("EVENT_RSVPS", rsvps));
    }
}
