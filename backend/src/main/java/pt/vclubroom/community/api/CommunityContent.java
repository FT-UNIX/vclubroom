package pt.vclubroom.community.api;

import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** What other modules need of the community (E32-S03): content for reports, and who moderates it. */
public interface CommunityContent {

    /** gone: deleted by its author or removed by a moderator. link: where it is in the app (null for room messages). */
    record ContentRef(UUID authorId, String excerpt, String link, boolean gone, String text, java.util.List<UUID> mediaIds, java.time.Instant editedAt,
                      boolean removed) { }

    Optional<ContentRef> post(UUID postId);

    Optional<ContentRef> roomMessage(long messageId);

    /** Admins, plus the community moderators they appointed. */
    boolean isModerator(UUID userId, boolean admin);

    /** The appointed community moderators (admins aren't listed). */
    Set<UUID> moderatorIds();
}
