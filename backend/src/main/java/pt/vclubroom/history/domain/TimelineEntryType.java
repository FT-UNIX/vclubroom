package pt.vclubroom.history.domain;

/** REVIVED is projected from E14-S02's ClubRevived. */
public enum TimelineEntryType {
    CREATION_REQUESTED,
    FOUNDED,
    OWNER_ADDED,
    OWNER_STEPPED_DOWN,
    OWNER_REMOVED,
    ARCHIVED,
    REVIVED,
    /** #1206: an archival undone within 30 days; the era goes on. */
    RESTORED
}
