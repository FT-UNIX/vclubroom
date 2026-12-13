package pt.vclubroom.forum.bridge;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.forum.events.CommentAdded;

/**
 * The forum in Rust, its listeners here (E61-S09): an event Rust raises in the outbox reaches Java's listeners as the
 * Spring event they always took; a new post goes on to discovery, in Rust, through discovery's bridge.
 */
@SpringBootTest
@Import({TestcontainersConfiguration.class, ForumBridgeIntegrationTests.Heard.class})
class ForumBridgeIntegrationTests {

    @Autowired
    NamedParameterJdbcTemplate jdbc;

    @Autowired
    Queue<CommentAdded> comments;

    @TestConfiguration
    static class Heard {
        final Queue<CommentAdded> comments = new ConcurrentLinkedQueue<>();

        @Bean
        Queue<CommentAdded> comments() {
            return comments;
        }

        @EventListener
        void on(CommentAdded e) {
            comments.add(e);
        }
    }

    private void fromRust(String kind, String payload) {
        jdbc.update("insert into outbox.messages (id, target, kind, payload) values (:id, 'java', :kind, cast(:payload as jsonb))",
            new MapSqlParameterSource("id", UUID.randomUUID()).addValue("kind", kind).addValue("payload", payload));
    }

    @Test
    void aPostFromRustReachesDiscoveryInRust() {
        UUID post = UUID.randomUUID();
        fromRust(ForumBridge.POST_PUBLISHED, """
            {"postId":"%s","channelId":"%s","spaceId":"%s","clubId":"%s","authorId":"%s","era":1,"title":null,
             "excerpt":"Hello","occurredAt":"2026-12-12T10:00:00.123456Z"}""".formatted(post, UUID.randomUUID(),
            UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID()));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() -> {
            List<String> rows = jdbc.queryForList("""
                select payload->>'excerpt' from outbox.messages
                where target = 'rust' and kind = :kind and payload->>'postId' = :post""",
                new MapSqlParameterSource("kind", ForumBridge.POST_PUBLISHED).addValue("post", post.toString()), String.class);
            assertThat(rows).containsExactly("Hello");
        });
    }

    @Test
    void aCommentFromRustIsTheSpringEvent() {
        UUID comment = UUID.randomUUID();
        UUID parentAuthor = UUID.randomUUID();
        fromRust(ForumBridge.COMMENT_ADDED, """
            {"commentId":"%s","postId":"%s","parentId":"%s","clubId":"%s","spaceId":"%s","authorId":"%s",
             "postAuthorId":"%s","parentAuthorId":"%s","excerpt":"Agreed","occurredAt":"2026-12-12T10:00:00Z"}"""
            .formatted(comment, UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), parentAuthor));
        Awaitility.await().atMost(Duration.ofSeconds(15)).untilAsserted(() ->
            assertThat(comments).anySatisfy(e -> {
                assertThat(e.commentId()).isEqualTo(comment);
                assertThat(e.parentAuthorId()).isEqualTo(parentAuthor);
                assertThat(e.excerpt()).isEqualTo("Agreed");
            }));
    }
}
