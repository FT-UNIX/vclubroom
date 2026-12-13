package pt.vclubroom.report.application;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import pt.vclubroom.media.api.MediaView;
import pt.vclubroom.identity.api.UserSummary;

/**
 * A report as moderators and admins see it (E25-S02): what was reported, by whom it was written, and a link. Never
 * who reported it. excerpt null with deleted true: the content was removed since. pictureUrl (E42-S02): a reported
 * profile picture as it was when reported.
 */
public record ReportView(UUID id, String targetType, String targetId, UUID clubId, UserSummary targetAuthor,
                         String reason, String details, String excerpt, String link, boolean deleted, Instant createdAt,
                         String pictureUrl, boolean sentToAdmins, Snapshot snapshot) {

    /**
     * #1237: the reported text and pictures as they were when reported ("As reported, Sun 13 Dec, 14:05"), for handlers.
     * changed: EDITED ("Edited after the report."), DELETED ("Deleted after the report."), REMOVED ("Removed by a
     * moderator after the report.", #365 F365-1) or null.
     */
    public record Snapshot(String text, List<MediaView> pictures, Instant at, String changed) {
    }
}
