package pt.vclubroom.discovery.bridge;

import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubProfileUpdated;
import pt.vclubroom.forum.events.PostPublished;
import pt.vclubroom.membership.events.MemberJoined;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * Discovery moved to the Rust backend (E61-S07, backend-rs/crates/areas/discovery): the club cards are built there
 * from these events while clubs, memberships and the forum are here. Each row's payload is the whole record, one row
 * per event, read by every Rust area that needs it (history reads club.approved too). Someone leaving a club reaches
 * Rust through goals' bridge (membership.member_left).
 *
 * <p>Stays when the rest of Java's discovery module is deleted, until those events are raised in Rust.
 */
@Component
class DiscoveryBridge {

    static final String PROFILE_UPDATED = "club.profile_updated";
    static final String APPROVED = "club.approved";
    static final String MEMBER_JOINED = "membership.member_joined";
    static final String POST_PUBLISHED = "forum.post_published";

    private final OutboxWriter outbox;

    DiscoveryBridge(OutboxWriter outbox) {
        this.outbox = outbox;
    }

    @ApplicationModuleListener
    void on(ClubProfileUpdated e) {
        outbox.write(OutboxWriter.Target.RUST, PROFILE_UPDATED, e);
    }

    @ApplicationModuleListener
    void on(ClubApproved e) {
        outbox.write(OutboxWriter.Target.RUST, APPROVED, e);
    }

    @ApplicationModuleListener
    void on(MemberJoined e) {
        outbox.write(OutboxWriter.Target.RUST, MEMBER_JOINED, e);
    }

    @ApplicationModuleListener
    void on(PostPublished e) {
        outbox.write(OutboxWriter.Target.RUST, POST_PUBLISHED, e);
    }
}
