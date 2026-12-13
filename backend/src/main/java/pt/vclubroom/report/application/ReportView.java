package pt.vclubroom.report.application;

import java.time.Instant;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/**
 * A report as moderators and admins see it (E25-S02): what was reported, by whom it was written, and a link. Never
 * who reported it. excerpt null with deleted true: the content was removed since. pictureUrl (E42-S02): a reported
 * profile picture as it was when reported.
 */
public record ReportView(UUID id, String targetType, String targetId, UUID clubId, UserSummary targetAuthor,
                         String reason, String details, String excerpt, String link, boolean deleted, Instant createdAt,
                         String pictureUrl, boolean sentToAdmins) {
}
