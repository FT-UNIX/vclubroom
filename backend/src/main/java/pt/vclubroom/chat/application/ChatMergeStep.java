package pt.vclubroom.chat.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/** E37-S04: chat messages, read positions and reactions (E58). */
@Component
class ChatMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    ChatMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        int messages = m.moveDistinct("chat.messages", "author_id", null, "channel_id", "client_nonce");
        m.move("chat.messages", "deleted_by");
        m.moveDistinct("chat.read_positions", "user_id", null, "channel_id");
        m.moveDistinct("chat.reactions", "user_id", null, "message_id", "emoji");
        return List.of(MergeCount.of("CHAT_MESSAGES", messages));
    }
}
