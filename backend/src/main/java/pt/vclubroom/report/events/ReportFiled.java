package pt.vclubroom.report.events;

import java.util.UUID;

/** A new report (E25-S02): clubId null means it's for platform admins. */
/** channelId: where the reported content is (null for a person); only moderators who can read it are told. */
public record ReportFiled(UUID reportId, UUID clubId, UUID channelId, String targetType, UUID targetAuthorId) {
}
