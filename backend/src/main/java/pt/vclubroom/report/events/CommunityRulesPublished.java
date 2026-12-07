package pt.vclubroom.report.events;

/** E42-S10: an admin published a new version of the community rules; tellEveryone: they asked for a notice to all. */
public record CommunityRulesPublished(int version, String note, boolean tellEveryone) {
}
