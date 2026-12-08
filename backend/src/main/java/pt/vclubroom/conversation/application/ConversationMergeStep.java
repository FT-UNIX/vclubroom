package pt.vclubroom.conversation.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/**
 * E37-S04, the design lead's rules: the two accounts' messages to each other are deleted; a person both accounts were
 * talking to ends up with one conversation (the merged-in one's messages join the other); group seats both had become
 * one; @mentions of the merged-in account point at the account that stays.
 */
@Component
class ConversationMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    ConversationMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        int between = jdbc.update("delete from conversation.conversations where direct_key = ?", directKey(from, into));
        int joined = 0;
        int moved = 0;
        List<Object[]> direct = jdbc.query("""
            select c.id, p.user_id from conversation.conversations c
            join conversation.participants p on p.conversation_id = c.id and p.user_id <> ?
            where c.kind = 'DIRECT' and exists (select 1 from conversation.participants me where me.conversation_id = c.id and me.user_id = ?)""",
            (rs, n) -> new Object[] {rs.getObject(1, UUID.class), rs.getObject(2, UUID.class)}, from, from);
        for (Object[] row : direct) {
            UUID conversation = (UUID) row[0];
            UUID other = (UUID) row[1];
            UUID existing = jdbc.query("select id from conversation.conversations where direct_key = ?",
                (rs, n) -> rs.getObject(1, UUID.class), directKey(into, other)).stream().findFirst().orElse(null);
            if (existing == null) {
                jdbc.update("update conversation.conversations set direct_key = ? where id = ?", directKey(into, other), conversation);
                moved++;
                continue;
            }
            jdbc.update("update conversation.messages set conversation_id = ? where conversation_id = ?", existing, conversation);
            jdbc.update("""
                update conversation.conversations set last_message_at = greatest(last_message_at,
                    (select last_message_at from conversation.conversations where id = ?)) where id = ?""", conversation, existing);
            jdbc.update("delete from conversation.conversations where id = ?", conversation);
            joined++;
        }
        int groups = jdbc.queryForObject("""
            select count(*) from conversation.participants p join conversation.conversations c on c.id = p.conversation_id
            where c.kind = 'GROUP' and p.user_id = ?""", Integer.class, from);
        m.moveDistinct("conversation.participants", "user_id", null, "conversation_id");
        m.move("conversation.conversations", "created_by");
        jdbc.update("update conversation.messages set client_nonce = null where author_id = ?", from);   // E58: retries are long over
        m.move("conversation.messages", "author_id");
        m.moveDistinct("conversation.reactions", "user_id", null, "message_id", "emoji");
        m.moveDistinct("conversation.settings", "user_id", null);
        jdbc.update("update conversation.messages set body = replace(body, ?, ?) where body like ?",
            "<@" + from + ">", "<@" + into + ">", "%<@" + from + ">%");
        return List.of(MergeCount.of("CONVERSATIONS", moved + groups), MergeCount.of("CONVERSATIONS_JOINED", joined),
            MergeCount.of("CONVERSATIONS_BETWEEN", between));
    }

    private static String directKey(UUID a, UUID b) {
        String x = a.toString();
        String y = b.toString();
        return x.compareTo(y) < 0 ? x + ":" + y : y + ":" + x;
    }
}
