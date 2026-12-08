package pt.vclubroom.community.application;

import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.merge.MergeSql;

/** E37-S04: Community posts, replies, room messages, reactions, pins and moderator seats. */
@Component
class CommunityMergeStep implements AccountMergeStep {

    private final JdbcTemplate jdbc;

    CommunityMergeStep(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<MergeCount> merge(UUID from, UUID into) {
        MergeSql m = new MergeSql(jdbc, from, into);
        int posts = m.moveDistinct("community.posts", "author_id", "{t}.repost_of is not null and {t}.deleted_at is null", "repost_of");
        posts += m.move("community.posts", "author_id");
        m.move("community.posts", "hidden_by");
        jdbc.update("update community.room_messages set client_nonce = null where author_id = ?", from);   // E58: retries are long over
        int room = m.move("community.room_messages", "author_id");
        m.move("community.room_messages", "hidden_by");
        m.moveDistinct("community.reactions", "user_id", null, "post_id", "emoji");
        m.moveDistinct("community.room_reactions", "user_id", null, "message_id", "emoji");
        m.moveDistinct("community.pinned_posts", "user_id", null);
        m.moveDistinct("community.moderators", "user_id", null);
        m.move("community.moderators", "appointed_by");
        return List.of(MergeCount.of("COMMUNITY_POSTS", posts), MergeCount.of("COMMUNITY_MESSAGES", room));
    }
}
