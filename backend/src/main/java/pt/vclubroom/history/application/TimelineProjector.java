package pt.vclubroom.history.application;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.club.events.ClubCreationRequested;
import pt.vclubroom.club.events.ClubRevived;
import pt.vclubroom.history.domain.TimelineEntryType;
import pt.vclubroom.history.persistence.TimelineEntryRepository;
import pt.vclubroom.membership.events.OwnerAdded;
import pt.vclubroom.membership.events.OwnerRemoved;
import pt.vclubroom.membership.events.OwnerSteppedDown;

/**
 * Builds the timeline from club and membership events (history.md §6). Every handler is idempotent (dedup key).
 * Owner events carry no era: the club's current era is read when the event is projected. That is the era the fact
 * happened in, because eras only change at an archival or a revival, which owners cannot overlap with.
 */
@Component
class TimelineProjector {

    private final TimelineEntryRepository entries;
    private final ClubCatalog clubs;
    private final ObjectMapper objectMapper;

    TimelineProjector(TimelineEntryRepository entries, ClubCatalog clubs, ObjectMapper objectMapper) {
        this.entries = entries;
        this.clubs = clubs;
        this.objectMapper = objectMapper;
    }

    @ApplicationModuleListener
    void on(ClubCreationRequested e) {
        record(e.clubId(), 0, TimelineEntryType.CREATION_REQUESTED, e.founderId(), e.founderId(), Map.of(),
            e.occurredAt(), "CREATION_REQUESTED:" + e.clubId());
    }

    @ApplicationModuleListener
    void on(ClubApproved e) {
        record(e.clubId(), e.era(), TimelineEntryType.FOUNDED, e.approvedBy(), e.founderId(), Map.of(),
            e.occurredAt(), "FOUNDED:" + e.clubId());
    }

    @ApplicationModuleListener
    void on(ClubArchived e) {
        if (entries.projectedAt(e.clubId(), "ARCHIVED:" + e.clubId() + ":" + e.endedEra(), e.occurredAt())) {
            return;                                                         // projected before the key named the moment
        }
        record(e.clubId(), e.endedEra(), TimelineEntryType.ARCHIVED, e.archivedBy(), null,
            Map.of("reason", e.reason() == null ? "" : e.reason(), "by", e.by()), e.occurredAt(),
            "ARCHIVED:" + e.clubId() + ":" + e.endedEra() + ":" + e.occurredAt());   // #1206: one per archival, restored or not
    }

    /** #1206: the era goes on; who restored it (owners, or "admin"). */
    @ApplicationModuleListener
    void on(pt.vclubroom.club.events.ClubRestored e) {
        record(e.clubId(), e.era(), TimelineEntryType.RESTORED, e.restoredBy(), null, Map.of("by", e.by()), e.occurredAt(),
            "RESTORED:" + e.clubId() + ":" + e.era() + ":" + e.occurredAt());
    }

    /** The first line of the new era: approved by the admin, about the new owner. */
    @ApplicationModuleListener
    void on(ClubRevived e) {
        record(e.clubId(), e.newEra(), TimelineEntryType.REVIVED, e.approvedBy(), e.newOwnerId(), Map.of(),
            e.occurredAt(), "REVIVED:" + e.clubId() + ":" + e.newEra());
    }

    @ApplicationModuleListener
    void on(OwnerAdded e) {
        record(e.clubId(), currentEra(e.clubId()), TimelineEntryType.OWNER_ADDED, e.by(), e.userId(),
            Map.of("reason", e.reason()), e.occurredAt(),
            "OWNER_ADDED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt());
    }

    @ApplicationModuleListener
    void on(OwnerSteppedDown e) {
        record(e.clubId(), currentEra(e.clubId()), TimelineEntryType.OWNER_STEPPED_DOWN, e.userId(), e.userId(),
            Map.of(), e.occurredAt(), "OWNER_STEPPED_DOWN:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt());
    }

    @ApplicationModuleListener
    void on(OwnerRemoved e) {
        record(e.clubId(), currentEra(e.clubId()), TimelineEntryType.OWNER_REMOVED, e.by(), e.userId(),
            Map.of("reason", e.reason()), e.occurredAt(),
            "OWNER_REMOVED:" + e.clubId() + ":" + e.userId() + ":" + e.occurredAt());
    }

    private int currentEra(UUID clubId) {
        return clubs.require(clubId).currentEra();
    }

    private void record(UUID clubId, int era, TimelineEntryType type, UUID actorId, UUID subjectId,
                        Map<String, Object> data, Instant occurredAt, String dedupKey) {
        entries.insertIfAbsent(UUID.randomUUID(), clubId, era, type.name(), actorId, subjectId, json(data),
            occurredAt, dedupKey);
    }

    private String json(Map<String, Object> data) {
        try {
            return objectMapper.writeValueAsString(data);
        } catch (JacksonException ex) {
            throw new IllegalArgumentException(ex);
        }
    }
}
