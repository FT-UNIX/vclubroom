package pt.vclubroom.club.api;

/** Lifecycle of a club: requested → approved (ACTIVE) or REJECTED (final); ACTIVE ⇄ ARCHIVED. */
public enum ClubStatus {
    PENDING_APPROVAL,
    ACTIVE,
    REJECTED,
    ARCHIVED;

    /** CLUB_NOT_ACTIVE's words for a change to a club that isn't active; never the raw status (#1768, failure-copy). */
    public String readOnly() {
        return this == ARCHIVED ? "This club is archived." : "This club is read-only for now.";
    }

    /** CLUB_NOT_ACTIVE's words on joining (Join, Ask to join, an invite link): never the raw status (#1768). */
    public String notTakingMembers() {
        return this == ARCHIVED ? "This club is archived, so it isn't taking members."
            : "This club isn't taking members right now.";
    }
}