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

    @ApplicationModuleListener
    void on(ReportFiled e) {
        if ("COMMUNITY_POST".equals(e.targetType()) || "ROOM_MESSAGE".equals(e.targetType())) {       // E32-S03
            Set<UUID> recipients = new java.util.HashSet<>(users.adminIds());
            recipients.addAll(community.moderatorIds());
            dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_RECEIVED, "New report to review",
                "Someone reported something in the Community. Open the community reports to look at it.", AppLinks.communityReports(),
                Map.of("reportId", e.reportId().toString()), "REPORT_RECEIVED:" + e.reportId()), recipients);
            return;
        }
        boolean club = e.clubId() != null;
        dispatcher.dispatch(new NotificationDraft(NotificationType.REPORT_RECEIVED,
            "New report to review",
            club ? "Someone reported something in your club. Open the club's reports to look at it."
                 : "Someone reported a person. Open Admin › Reports to look at it.",
            club ? AppLinks.clubReports(clubs.require(e.clubId()).slug()) : AppLinks.adminReports(),
            Map.of("reportId", e.reportId().toString()),
            "REPORT_RECEIVED:" + e.reportId()),
            club ? moderatorsWhoCanRead(e) : Set.copyOf(users.adminIds()));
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
