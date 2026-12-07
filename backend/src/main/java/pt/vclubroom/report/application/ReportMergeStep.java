package pt.vclubroom.report.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/** E37-S04: reports made (still anonymous to the reported), reports about the person, and decisions. */
@Component
class ReportMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    ReportMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        int made = m.moveDistinct("report.reports", "reporter_id", null, "target_type", "target_id");
        int about = m.move("report.reports", "target_author_id");
        // Reports about the person (and, E42-S02, their picture) follow them. Where the same reporter already reported the
        // account that stays (the same picture, for pictures), the other report goes: one per reporter and target.
        jdbc.update("""
            delete from report.reports f where f.target_type in ('USER', 'PROFILE_PICTURE') and f.target_id = ?
              and exists (select 1 from report.reports i where i.target_type = f.target_type and i.target_id = ?
                          and i.reporter_id = f.reporter_id and (f.target_type = 'USER' or md5(i.picture_url) = md5(f.picture_url)))""",
            from.toString(), into.toString());
        about += jdbc.update("update report.reports set target_id = ? where target_type in ('USER', 'PROFILE_PICTURE') and target_id = ?",
            into.toString(), from.toString());
        m.move("report.reports", "decided_by");
        return List.of(MergeCount.of("REPORTS", made + about));
    }
}
