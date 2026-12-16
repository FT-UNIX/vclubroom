package pt.vclubroom.identity.api;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** How other modules look up users. Implemented by identity.application.UserDirectoryService. */
public interface UserDirectory {

    Optional<UserSummary> findById(UUID userId);

    /** By login, ignoring case (the demo seeders know their people by login). */
    Optional<UserSummary> findByLogin(String login);

    /** Batch lookup used to decorate lists (authors, members). Missing IDs are simply absent. */
    Map<UUID, UserSummary> findByIds(Collection<UUID> userIds);

    Optional<UserContact> contactOf(UUID userId);

    /** For profile pages (E24-S01), by login ignoring case. */
    Optional<UserProfile> profileByLogin(String login);

    List<UUID> adminIds();

    /** E42-S07: everyone whose Clubroom name or display name contains the query, ignoring case (follow list search). */
    Set<UUID> idsMatching(String query);

    /** Everyone who can sign in (E42-S10: a notice to all, such as new community rules). */
    List<UUID> activeUserIds();

    /** #1215 (MO-1): those of these people who can sign in, so disabled accounts are never asked to handle anything. */
    Set<UUID> activeAmong(java.util.Collection<UUID> userIds);

    /** #1194 (U-191 A, FD-13b G-1): a 42 account from another campus; they can't start or own clubs. Unknown ids aren't. */
    boolean isGuest(UUID userId);
}
