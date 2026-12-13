package pt.vclubroom.report.events;

import java.util.UUID;

/** #1215 (MO-1): a club's moderator sent a report to the platform admins. */
public record ReportSentToAdmins(UUID reportId, UUID clubId, UUID targetAuthorId) {
}
