package pt.vclubroom.club.application;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.api.JoinPolicy;

/** Application-level view of a club, returned by the services and turned into ClubResponse by the web layer. */
public record ClubDetails(UUID id, String slug, String name, String tagline, String description, String category,
                          List<String> tags, String avatarUrl, String bannerUrl, ClubStatus status,
                          JoinPolicy joinPolicy, UUID founderId, int currentEra, String reviewNote,
                          Instant createdAt, List<Era> eras, Instant restoreUntil, String archivedBy,
                          String archiveReason,
                          @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                          Boolean blocked) {

    /**
     * blocked (#1142): on one club's page only, whether its moderators blocked the person looking (the archived
     * banner then says they can't revive it). Absent elsewhere.
     */
    public ClubDetails withBlocked(boolean blocked) {
        return new ClubDetails(id, slug, name, tagline, description, category, tags, avatarUrl, bannerUrl, status, joinPolicy,
            founderId, currentEra, reviewNote, createdAt, eras, restoreUntil, archivedBy, archiveReason, blocked);
    }

    public record Era(int number, Instant startedAt, String startReason, Instant endedAt, String endReason) {
    }
}