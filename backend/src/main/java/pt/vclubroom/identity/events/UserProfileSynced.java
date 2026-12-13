package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** Published at every 42 login with the facts the group module needs to sync campus groups. */
public record UserProfileSynced(UUID userId,
                                String login,
                                Integer poolYear,
                                String poolMonth,
                                List<String> campusNames,
                                List<String> cursusSlugs,
                                boolean alumni,
                                boolean homeCampus,
                                Instant occurredAt,
                                boolean campusKnown) {

    /**
     * #1323 (F401-1): campusKnown false when 42 sent no primary campus: the groups stay as they are, since only a known
     * campus outside 42 Lisboa takes Lisboa's away.
     */
    public UserProfileSynced(UUID userId, String login, Integer poolYear, String poolMonth, List<String> campusNames,
                             List<String> cursusSlugs, boolean alumni, boolean homeCampus, Instant occurredAt) {
        this(userId, login, poolYear, poolMonth, campusNames, cursusSlugs, alumni, homeCampus, occurredAt, true);
    }
}
