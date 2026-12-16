package pt.vclubroom.notification.application;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.report.events.CommunityRulesPublished;
import pt.vclubroom.report.events.ReportFiled;
import pt.vclubroom.report.events.ReportHandled;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/** Reports (E25-S02): the people who handle them hear of new ones; the reporter hears that theirs was handled. */
@Component
class ReportNotificationListener {

    private final NotificationDispatcher dispatcher;
    private final ClubAuthorization authorization;
    private final UserDirectory users;
    private final ClubCatalog clubs;
    private final SpaceAccessPolicy access;
    private final pt.vclubroom.community.api.CommunityContent community;

    ReportNotificationListener(NotificationDispatcher dispatcher, ClubAuthorization authorization, UserDirectory users,
                               ClubCatalog clubs, SpaceAccessPolicy access, pt.vclubroom.community.api.CommunityContent community) {
        this.community = community;
        this.dispatcher = dispatcher;
        this.authorization = authorization;
        this.users = users;
        this.clubs = clubs;
        this.access = access;
    }

    /** E42-S10: new community rules, when the admin chose to tell everyone (in the app only; people can turn it off). */
    @ApplicationModuleListener
    void on(CommunityRulesPublished e) {
        if (!e.tellEveryone()) {
            return;
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.COMMUNITY_RULES_UPDATED,
            "The community rules were updated", e.note() == null ? "Read what changed." : "What changed: " + e.note(),
            AppLinks.rules(), Map.of("version", e.version()), "COMMUNITY_RULES_UPDATED:" + e.version()), users.activeUserIds());
    }

    /**
     * #1215 (MO-1, MO-9): everyone who can handle it, never a disabled account and never the reported person; when that
     * leaves nobody, the admins at once ("Moderators and admins look at every report").
     */
    @ApplicationModuleListener
    void on(ReportFiled e) {
        Map<String, Object> data = Map.of("reportId", e.reportId().toString());
        String key = "REPORT_RECEIVED:" + e.reportId();
        if ("COMMUNITY_POST".equals(e.targetType()) || "ROOM_MESSAGE".equals(e.targetType())) {       // E32-S03
            Set<UUID> recipients = new java.util.HashSet<>(users.adminIds());
            recipients.addAll(community.moderatorIds());
            dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_RECEIVED, "New report in Community",  // NT-T7: where it is
                "Someone reported something in the Community. Open the community reports to look at it.", AppLinks.communityReports(),
                data, key), handlers(recipients, e.targetAuthorId()));
            return;
        }
        if (e.clubId() == null) {
            dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_RECEIVED, "New report about a person",  // NT-T7
                "Someone reported a person. Open Admin › Reports to look at it.", AppLinks.adminReports(), data, key),
                handlers(users.adminIds(), e.targetAuthorId()));
            return;
        }
        Set<UUID> moderators = handlers(moderatorsWhoCanRead(e), e.targetAuthorId());
        if (moderators.isEmpty()) {                                     // nobody in the club can: the admins
            dispatcher.dispatch(needsAnAdmin(e.clubId(), "No moderator there can look at it.", data, key),
                handlers(users.adminIds(), e.targetAuthorId()));
            return;
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_RECEIVED, "New report in " + clubs.require(e.clubId()).name(),   // NT-T7: "New report in Robot Lab"
            "Someone reported something in your club. Open the club's reports to look at it.",
            AppLinks.clubReports(clubs.require(e.clubId()).slug()), data, key), moderators);
    }

    /** #1215 (MO-1): a club's moderator sent a report on; the admins hear of it. */
    @ApplicationModuleListener
    void on(pt.vclubroom.report.events.ReportSentToAdmins e) {
        dispatcher.dispatch(needsAnAdmin(e.clubId(), "A moderator sent it to admins.", Map.of("reportId", e.reportId().toString()),
            "REPORT_SENT_TO_ADMINS:" + e.reportId()), handlers(users.adminIds(), e.targetAuthorId()));
    }

    /**
     * One notice, three reasons: a moderator sent it, nobody there can look at it, or (with #1141) the club is
     * suspended: "{club} is suspended, so admins decide its reports."
     */
    private NotificationDraft needsAnAdmin(UUID clubId, String why, Map<String, Object> data, String key) {
        return new NotificationDraft(NotificationType.REPORT_RECEIVED, "Report from " + clubs.require(clubId).name() + " needs an admin",
            why, AppLinks.adminReports(), data, key);
    }

    private Set<UUID> handlers(java.util.Collection<UUID> candidates, UUID reported) {
        Set<UUID> them = new java.util.HashSet<>(users.activeAmong(candidates));
        them.remove(reported);
        return them;
    }

    /** CONTENT_MODERATE alone doesn't open a restricted space: only moderators who can read the content are told. */
    private Set<UUID> moderatorsWhoCanRead(ReportFiled e) {
        Set<UUID> holders = authorization.holdersOf(e.clubId(), ClubPermission.CONTENT_MODERATE);
        if (e.channelId() == null) {
            return holders;
        }
        if (!access.channelExists(e.channelId())) {                    // gone: nobody can read it (checked without an
            return Set.of();                                            // exception, which would spoil the transaction)
        }
        return holders.stream().filter(id -> access.forChannel(e.channelId(), new Actor(id, false)).canRead())
            .collect(Collectors.toSet());
    }

    @ApplicationModuleListener
    void on(ReportHandled e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_HANDLED,
            "Your report was handled", "Thanks for telling us. The people who look after this have dealt with it.",
            null, Map.of(), "REPORT_HANDLED:" + e.reportId()), Set.of(e.reporterId()));
    }
}
