package pt.vclubroom.forum.api;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Where a post or comment lives and who wrote it, for modules that point at forum content (reports, E25-S02). */
public interface ForumContent {

    /** link: the app's route to it (/posts/<id>). deleted: true when it was removed since. */
    record ContentRef(UUID clubId, UUID channelId, UUID authorId, String excerpt, String link, boolean deleted, String text, java.util.List<UUID> mediaIds, java.time.Instant editedAt,
                      boolean removed) { }

    Optional<ContentRef> post(UUID postId);

    /** Each published post's channel (#1088: the activity feed asks whether the viewer can open it; a deleted one is none). */
    Map<UUID, UUID> channelsOf(Collection<UUID> postIds);

    Optional<ContentRef> comment(UUID commentId);
}
