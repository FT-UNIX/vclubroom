package pt.vclubroom.forum.bridge;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.forum.events.CommentAdded;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.shared.outbox.BridgeEvent;
import tools.jackson.databind.ObjectMapper;

/**
 * The forum moved to the Rust backend (E61-S09, backend-rs/crates/areas/posts). Its events still have listeners here:
 * notifications, the activity feed, the operations counters, and discovery's bridge (which hands PostPublished back to
 * Rust for the club cards). Rust raises them in the outbox (forum.*), and this turns each row back into the Spring
 * event those listeners take: the payload is the record's JSON.
 *
 * <p>Stays, with forum/events, when the rest of Java's forum module is deleted, until those listeners move too.
 */
@Component
class ForumBridge {

    static final String POST_PUBLISHED = "forum.post_published";
    static final String COMMENT_ADDED = "forum.comment_added";

    private final ApplicationEventPublisher events;
    private final ObjectMapper json;

    ForumBridge(ApplicationEventPublisher events, ObjectMapper json) {
        this.events = events;
        this.json = json;
    }

    @ApplicationModuleListener
    void on(BridgeEvent event) {
        Class<?> type = switch (event.kind()) {
            case POST_PUBLISHED -> PostPublished.class;
            case COMMENT_ADDED -> CommentAdded.class;
            default -> null;
        };
        if (type != null) {
            events.publishEvent(json.readValue(event.payload(), type));
        }
    }
}
