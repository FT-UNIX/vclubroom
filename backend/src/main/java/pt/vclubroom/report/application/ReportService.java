package pt.vclubroom.report.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.chat.api.ChatContent;
import pt.vclubroom.conversation.api.ConversationContent;
import pt.vclubroom.forum.api.ForumContent;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.report.events.ReportFiled;
import pt.vclubroom.report.events.ReportHandled;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/**
 * Reports (E25-S02): about a post, comment, chat message or person. Content in a club goes to that club's moderators
 * (CONTENT_MODERATE); people go to platform admins. One report per person and target; the reporter is never shown.
 */
@Service
public class ReportService {

    static final Set<String> TYPES = Set.of("POST", "COMMENT", "MESSAGE", "USER", "DIRECT_MESSAGE", "COMMUNITY_POST", "ROOM_MESSAGE",
        "EMOJI",                                                     // E39-S02: a club's emoji to its queue, the Community's to admins
        "PROFILE_PICTURE");                                          // E42-S02: someone's picture, to admins

    /** Community content (E32-S03): no club; admins and community moderators handle it. */
    static final Set<String> COMMUNITY_TYPES = Set.of("COMMUNITY_POST", "ROOM_MESSAGE");
    static final Set<String> REASONS = Set.of("SPAM", "HARASSMENT", "INAPPROPRIATE", "OTHER");

    /** conversationId: a direct message's conversation (E27-S04), which only its participants may report from. */
    private record Target(UUID clubId, UUID channelId, UUID conversationId, UUID authorId, String excerpt, String link, boolean deleted,
                          String text, List<UUID> mediaIds, Instant editedAt, boolean removed) {
        Target(UUID clubId, UUID channelId, UUID conversationId, UUID authorId, String excerpt, String link, boolean deleted) {
            this(clubId, channelId, conversationId, authorId, excerpt, link, deleted, null, List.of(), null, false);
        }
    }

    private final JdbcTemplate jdbc;
    private final ForumContent forum;
    private final ChatContent chat;
    private final ConversationContent conversations;
    private final pt.vclubroom.community.api.CommunityContent community;
    private final UserDirectory users;
    private final ClubAuthorization authorization;
    private final SpaceAccessPolicy access;
    private final ApplicationEventPublisher events;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final Clock clock;
    private final pt.vclubroom.club.api.ClubCatalog clubs;
    private final pt.vclubroom.emoji.api.EmojiCatalog customEmoji;
    private final pt.vclubroom.identity.api.ProfilePictures pictures;

    private final pt.vclubroom.media.api.MediaCatalog media;

    ReportService(JdbcTemplate jdbc, ForumContent forum, ChatContent chat, ConversationContent conversations,
                  pt.vclubroom.community.api.CommunityContent community, UserDirectory users,
                  ClubAuthorization authorization, SpaceAccessPolicy access, ApplicationEventPublisher events,
                  pt.vclubroom.audit.api.AuditTrail audit, Clock clock,
                  pt.vclubroom.club.api.ClubCatalog clubs, pt.vclubroom.emoji.api.EmojiCatalog customEmoji,
                  pt.vclubroom.identity.api.ProfilePictures pictures, pt.vclubroom.media.api.MediaCatalog media) {
        this.pictures = pictures;
        this.media = media;
        this.clubs = clubs;
        this.customEmoji = customEmoji;
        this.audit = audit;
        this.community = community;
        this.jdbc = jdbc;
        this.forum = forum;
        this.chat = chat;
        this.conversations = conversations;
        this.users = users;
        this.authorization = authorization;
        this.access = access;
        this.events = events;
        this.clock = clock;
    }

    @Transactional
    public UUID file(Actor actor, String targetType, String targetId, String reason, String details) {
        if (targetType == null || !TYPES.contains(targetType)) {
            throw new InvalidRequestException("REPORT_TARGET_INVALID", "Choose a post, comment, message or person to report.");
        }
        if (reason == null || !REASONS.contains(reason)) {
            throw new InvalidRequestException("REPORT_REASON_INVALID", "Choose a reason.");
        }
        Target target = resolve(targetType, targetId)
            .filter(t -> canRead(actor, t))                              // what you can't read, you can't report
            .filter(t -> !"EMOJI".equals(targetType) || t.clubId() == null || actor.admin()
                || authorization.isActiveMember(t.clubId(), actor.userId()))   // a club's emoji: its members
            .orElseThrow(() -> new NotFoundException("REPORT_TARGET_NOT_FOUND", "What you're reporting doesn't exist any more."));
        if (target.authorId().equals(actor.userId())) {
            throw new InvalidRequestException("CANNOT_REPORT_YOURSELF", "You can't report yourself.");
        }
        var picture = "PROFILE_PICTURE".equals(targetType) ? pictures.current(target.authorId())       // E42-S02: as it is now
            .orElseThrow(() -> new NotFoundException("REPORT_TARGET_NOT_FOUND", "They don't show a picture any more.")) : null;
        UUID id = UUID.randomUUID();
        Instant now = clock.instant();
        int inserted = jdbc.update("""
            insert into report.reports (id, reporter_id, target_type, target_id, club_id, target_author_id, reason, details, created_at,
                                        picture_ref, picture_url, snapshot_text, snapshot_media, snapshot_at)
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing""",
            id, actor.userId(), targetType, targetId, target.clubId(), target.authorId(), reason,
            details == null || details.isBlank() ? null : details.strip(), Timestamp.from(now),
            picture == null ? null : picture.ref(), picture == null ? null : picture.url(),
            target.text(), target.mediaIds().toArray(UUID[]::new), target.text() == null ? null : Timestamp.from(now));   // #1237
        if (inserted == 0) {
            throw new ConflictException("ALREADY_REPORTED", "You've already reported this. Moderators will look at it.");
        }
        events.publishEvent(new ReportFiled(id, target.clubId(), target.channelId(), targetType, target.authorId()));
        return id;
    }

    /** A club's open reports, for its moderators. */
    @Transactional(readOnly = true)
    public List<ReportView> clubQueue(Actor actor, UUID clubId) {
        if (!authorization.hasPermission(clubId, actor, ClubPermission.CONTENT_MODERATE)) {
            throw new ForbiddenException("PERMISSION_DENIED", "Only the club's moderators see its reports.");
        }
        // Only content this moderator may read: CONTENT_MODERATE doesn't open restricted spaces (SPACE_ACCESS_ALL does).
        return views(jdbc.queryForList("""
            select * from report.reports where club_id = ? and status = 'OPEN' and target_author_id is distinct from ?
            order by created_at desc""", clubId, actor.userId()), actor);                // #1215: never your own
    }

    /** Reports about people (and direct messages), for platform admins (SecurityConfig limits /api/admin to them). */
    @Transactional(readOnly = true)
    public List<ReportView> adminQueue(Actor actor) {
        return views(jdbc.queryForList("""
            select * from report.reports where club_id is null and status = 'OPEN'
              and target_type not in ('COMMUNITY_POST', 'ROOM_MESSAGE') and target_author_id is distinct from ?
            order by created_at desc""", actor.userId()), null);                    // #1215: never your own
    }

    /**
     * E34-S06: open reports about club content across all clubs, for platform admins, one row per reported item, the
     * longest-waiting first. Admins oversee every club, so content in restricted spaces is shown too. Never their own
     * (#1215, #1482), as in every other queue.
     */
    @Transactional(readOnly = true)
    public pt.vclubroom.shared.web.PageResponse<AdminClubReport> adminClubQueue(Actor actor, int page, int size) {
        int pageSize = Math.clamp(size, 1, 100);
        int pageNo = Math.max(page, 0);
        List<Map<String, Object>> rows = jdbc.queryForList("""
            select * from (
                select distinct on (target_type, target_id) r.*, count(*) over w as reporters, min(created_at) over w as first_reported,
                       array_agg(id) over w as report_ids, bool_or(sent_to_admins_at is not null) over w as sent_any
                from report.reports r where club_id is not null and status = 'OPEN' and target_author_id is distinct from ?
                window w as (partition by target_type, target_id)
                order by target_type, target_id, created_at desc) items
            order by sent_any desc, first_reported, target_id limit ? offset ?""", actor.userId(), pageSize, pageNo * pageSize);   // #1215: sent first
        Long total = jdbc.queryForObject(
            "select count(distinct (target_type, target_id)) from report.reports where club_id is not null and status = 'OPEN'"
                + " and target_author_id is distinct from ?", Long.class, actor.userId());
        List<ReportView> views = views(rows, null);
        Map<UUID, pt.vclubroom.club.api.ClubSnapshot> clubById = clubs.findByIds(
            rows.stream().map(r -> (UUID) r.get("club_id")).collect(java.util.stream.Collectors.toSet()));
        List<AdminClubReport> items = new java.util.ArrayList<>();
        for (int i = 0; i < rows.size(); i++) {
            Map<String, Object> r = rows.get(i);
            var club = clubById.get((UUID) r.get("club_id"));
            UUID[] ids;
            try {
                ids = (UUID[]) ((java.sql.Array) r.get("report_ids")).getArray();
            } catch (java.sql.SQLException e) {
                throw new IllegalStateException(e);
            }
            items.add(new AdminClubReport(views.get(i), club == null ? null : club.slug(), club == null ? null : club.name(),
                ((Number) r.get("reporters")).intValue(), ((Timestamp) r.get("first_reported")).toInstant(), List.of(ids)));
        }
        return new pt.vclubroom.shared.web.PageResponse<>(items, pageNo, pageSize, total == null ? 0 : total);
    }

    /** Reports about community content (E32-S03), for admins and community moderators. */
    @Transactional(readOnly = true)
    public List<ReportView> communityQueue(Actor actor) {
        if (!community.isModerator(actor.userId(), actor.admin())) {
            throw new ForbiddenException("NOT_A_COMMUNITY_MODERATOR", "Only community moderators see these reports.");
        }
        return views(jdbc.queryForList("""
            select * from report.reports where target_type in ('COMMUNITY_POST', 'ROOM_MESSAGE') and status = 'OPEN'
              and target_author_id is distinct from ?
            order by created_at desc""", actor.userId()), null);                     // #1215: never your own
    }

    /** outcome: DISMISSED (nothing to do) or ACTIONED (handled, e.g. the content was deleted). */
    @Transactional
    public void decide(Actor actor, UUID reportId, String outcome) {
        if (!"DISMISSED".equals(outcome) && !"ACTIONED".equals(outcome)) {
            throw new InvalidRequestException("REPORT_OUTCOME_INVALID", "Dismiss the report, or mark it handled.");
        }
        Map<String, Object> row = jdbc.queryForList("select * from report.reports where id = ? for update", reportId).stream()
            .findFirst().orElseThrow(() -> new NotFoundException("REPORT_NOT_FOUND", "This report isn't available."));
        UUID clubId = (UUID) row.get("club_id");
        boolean allowed = COMMUNITY_TYPES.contains((String) row.get("target_type")) ? community.isModerator(actor.userId(), actor.admin())
            : clubId == null || actor.admin() ? actor.admin()                              // E34-S06: admins decide club reports too
            : authorization.hasPermission(clubId, actor, ClubPermission.CONTENT_MODERATE)
            && resolve((String) row.get("target_type"), (String) row.get("target_id"))
                .map(t -> channelGone(t, actor) || canRead(actor, t)).orElse(true);           // gone with its channel: decidable
        if (!allowed) {
            throw new ForbiddenException("PERMISSION_DENIED", "You can't handle this report.");
        }
        if (actor.userId().equals(row.get("target_author_id"))) {                  // #1215 (MO-9): never your own
            throw new ForbiddenException("REPORT_ABOUT_YOU", "This report is about you, so someone else will decide it.");
        }
        if (!"OPEN".equals(row.get("status"))) {
            throw new ConflictException("REPORT_ALREADY_HANDLED", "Someone already handled this report.");
        }
        jdbc.update("update report.reports set status = ?, decided_by = ?, decided_at = ? where id = ?",
            outcome, actor.userId(), Timestamp.from(clock.instant()), reportId);
        events.publishEvent(new ReportHandled(reportId, (UUID) row.get("reporter_id")));
        if (clubId == null) {                                    // E35: platform-level reports (people, community)
            audit.record(actor.userId(), "REPORT_" + outcome, "REPORT", reportId.toString(), (String) row.get("target_type"),
                java.util.Map.of("targetId", String.valueOf(row.get("target_id")), "reason", String.valueOf(row.get("reason"))));
        }
    }

    /**
     * #1531: a moderator went to remove Community content its author had deleted already: its open reports are decided
     * ACTIONED by that moderator (with decided_at, so they age out with the rest: #1534), and each reporter hears back.
     */
    @org.springframework.modulith.events.ApplicationModuleListener
    void on(pt.vclubroom.community.api.ContentAlreadyDeleted e) {
        Instant now = clock.instant();
        for (Map<String, Object> row : jdbc.queryForList("""
                update report.reports set status = 'ACTIONED', decided_by = ?, decided_at = ?
                where target_type = ? and target_id = ? and status = 'OPEN' returning id, reporter_id""",
            e.moderatorId(), Timestamp.from(now), e.targetType(), e.targetId())) {
            events.publishEvent(new ReportHandled((UUID) row.get("id"), (UUID) row.get("reporter_id")));
        }
    }

    /**
     * #1215 (MO-1): a club moderator who can't or won't decide a report sends it to the platform admins. It stays in the
     * club's queue (either side may decide it); admins are told, and the club's log has it.
     */
    @Transactional
    public void sendToAdmins(Actor actor, UUID reportId) {
        Map<String, Object> row = jdbc.queryForList("select * from report.reports where id = ? for update", reportId).stream()
            .findFirst().orElseThrow(() -> new NotFoundException("REPORT_NOT_FOUND", "This report isn't available."));
        UUID clubId = (UUID) row.get("club_id");
        boolean allowed = clubId != null && authorization.hasPermission(clubId, actor, ClubPermission.CONTENT_MODERATE)
            && resolve((String) row.get("target_type"), (String) row.get("target_id"))
                .map(t -> channelGone(t, actor) || canRead(actor, t)).orElse(true);
        if (!allowed) {
            throw new ForbiddenException("PERMISSION_DENIED", "You can't handle this report.");
        }
        if (actor.userId().equals(row.get("target_author_id"))) {                  // #1425: never your own, as decide
            throw new ForbiddenException("REPORT_ABOUT_YOU", "This report is about you, so someone else will decide it.");
        }
        if (!"OPEN".equals(row.get("status"))) {
            throw new ConflictException("REPORT_ALREADY_HANDLED", "Someone already handled this report.");
        }
        if (row.get("sent_to_admins_at") != null) {
            throw new ConflictException("REPORT_ALREADY_SENT", "This report is already with the admins.");
        }
        jdbc.update("update report.reports set sent_to_admins_at = ?, sent_to_admins_by = ? where id = ?",
            Timestamp.from(clock.instant()), actor.userId(), reportId);
        events.publishEvent(new pt.vclubroom.report.events.ReportSentToAdmins(reportId, clubId, (UUID) row.get("target_author_id")));
        audit.record(actor.userId(), "CLUB_REPORT_SENT_TO_ADMINS", "CLUB", clubId.toString(), null,
            Map.of("reportId", reportId.toString(), "targetType", String.valueOf(row.get("target_type")),
                "targetId", String.valueOf(row.get("target_id"))));
    }

    /**
     * E42-S02: an admin removes a reported profile picture, with a reason (for the audit log, never shown to the person).
     * Every open report of that picture is closed as handled; the person is told by identity. PICTURE_CHANGED when the
     * reported picture is gone already: the admin can dismiss the report instead.
     */
    @Transactional
    public void removeReportedPicture(Actor actor, UUID reportId, String reason) {
        if (!actor.admin()) {
            throw new ForbiddenException("PERMISSION_DENIED", "Only admins remove pictures.");
        }
        String why = pt.vclubroom.shared.error.AuditReasons.require(reason);         // F384-7: refused past 500, never cut
        Map<String, Object> row = jdbc.queryForList("select * from report.reports where id = ? for update", reportId).stream()
            .findFirst().orElseThrow(() -> new NotFoundException("REPORT_NOT_FOUND", "This report isn't available."));
        if (actor.userId().equals(row.get("target_author_id"))) {                  // #1215 (MO-9)
            throw new ForbiddenException("REPORT_ABOUT_YOU", "This report is about you, so someone else will decide it.");
        }
        if (!"PROFILE_PICTURE".equals(row.get("target_type"))) {
            throw new InvalidRequestException("REPORT_NOT_A_PICTURE", "This report isn't about a profile picture.");
        }
        if (!"OPEN".equals(row.get("status"))) {
            throw new ConflictException("REPORT_ALREADY_HANDLED", "Someone already handled this report.");
        }
        UUID person = (UUID) row.get("target_author_id");
        String ref = (String) row.get("picture_ref");
        pictures.removeByAdmin(person, ref, (String) row.get("picture_url"));
        List<Map<String, Object>> closed = jdbc.queryForList("""
            update report.reports set status = 'ACTIONED', decided_by = ?, decided_at = ?
            where target_type = 'PROFILE_PICTURE' and target_author_id = ? and picture_ref = ? and status = 'OPEN'
            returning id, reporter_id""", actor.userId(), Timestamp.from(clock.instant()), person, ref);
        closed.forEach(r -> events.publishEvent(new ReportHandled((UUID) r.get("id"), (UUID) r.get("reporter_id"))));
        audit.record(actor.userId(), "PROFILE_PICTURE_REMOVED", "USER", person.toString(),
            users.findById(person).map(UserSummary::login).orElse(null), Map.of("reason", why, "reportId", reportId.toString()));
    }

    private Optional<Target> resolve(String type, String id) {
        try {
            return switch (type) {
                case "POST" -> forum.post(UUID.fromString(id)).map(r -> new Target(r.clubId(), r.channelId(), null, r.authorId(), r.excerpt(), r.link(), r.deleted(), r.text(), r.mediaIds(), r.editedAt(), r.removed()));
                case "COMMENT" -> forum.comment(UUID.fromString(id)).map(r -> new Target(r.clubId(), r.channelId(), null, r.authorId(), r.excerpt(), r.link(), r.deleted(), r.text(), r.mediaIds(), r.editedAt(), r.removed()));
                case "MESSAGE" -> chat.message(Long.parseLong(id)).map(r -> new Target(r.clubId(), r.channelId(), null, r.authorId(), r.excerpt(), null, r.deleted(), r.text(), r.mediaIds(), r.editedAt(), r.removed()));
                case "COMMUNITY_POST" -> community.post(UUID.fromString(id))
                    .map(r -> new Target(null, null, null, r.authorId(), r.excerpt(), r.link(), r.gone(), r.text(), r.mediaIds(), r.editedAt(), r.removed()));
                case "ROOM_MESSAGE" -> community.roomMessage(Long.parseLong(id))
                    .map(r -> new Target(null, null, null, r.authorId(), r.excerpt(), null, r.gone(), r.text(), r.mediaIds(), r.editedAt(), r.removed()));
                case "EMOJI" -> customEmoji.find(UUID.fromString(id))
                    .map(e -> new Target(e.clubId(), null, null, e.addedBy(), ":" + e.name() + ":", null, false));
                case "DIRECT_MESSAGE" -> conversations.message(Long.parseLong(id))
                    .map(r -> new Target(null, null, r.conversationId(), r.authorId(), r.excerpt(), null, r.deleted(), r.text(), r.mediaIds(), r.editedAt(), false));    // only its author deletes one
                default -> users.findById(UUID.fromString(id)).map(u -> new Target(null, null, null, u.id(), null, AppLinks.profile(u.login()), false));
            };
        } catch (IllegalArgumentException e) {                         // not a uuid / not a number
            return Optional.empty();
        }
    }

    /** People have no channel; content needs read access to its channel (a deleted channel: nobody). */
    private boolean canRead(Actor actor, Target target) {
        if (target.conversationId() != null) {                          // a direct message: its participants only
            return conversations.isParticipant(target.conversationId(), actor.userId());
        }
        if (target.channelId() == null) {
            return true;
        }
        if (!access.channelExists(target.channelId())) {
            return false;                                               // gone: nobody reads it (and no exception here)
        }
        return access.forChannel(target.channelId(), actor).canRead();
    }

    /** Whether the content's channel no longer exists (checked without an exception, so the transaction stays usable). */
    private boolean channelGone(Target target, Actor actor) {
        return target.channelId() != null && !access.channelExists(target.channelId());
    }

    /**
     * #1237: what was reported, as it was at report time, and whether it changed since (REMOVED by a moderator, DELETED
     * by its author, else EDITED when edited after the copy was taken; #365 F365-1); null when nothing was copied (people, pictures, emoji, reports from before the copies).
     */
    private ReportView.Snapshot snapshot(Map<String, Object> row, Target now) {
        Timestamp at = (Timestamp) row.get("snapshot_at");
        if (at == null) {
            return null;
        }
        List<UUID> ids = uuids(row.get("snapshot_media"));
        Map<UUID, pt.vclubroom.media.api.MediaView> files = ids.isEmpty() ? Map.of() : media.resolve(ids);
        String changed = now.removed() ? "REMOVED" : now.deleted() ? "DELETED"
            : now.editedAt() != null && now.editedAt().isAfter(at.toInstant()) ? "EDITED" : null;
        return new ReportView.Snapshot((String) row.get("snapshot_text"),
            ids.stream().map(files::get).filter(java.util.Objects::nonNull).toList(), at.toInstant(), changed);
    }

    private static List<UUID> uuids(Object array) {
        try {
            return array == null ? List.of() : List.of((UUID[]) ((java.sql.Array) array).getArray());
        } catch (java.sql.SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    /** viewer null: an admin's queue (people only); otherwise only what the viewer may read. */
    private List<ReportView> views(List<Map<String, Object>> rows, Actor viewer) {
        Map<UUID, UserSummary> authors = users.findByIds(rows.stream().map(r -> (UUID) r.get("target_author_id")).distinct().toList());
        return rows.stream().map(r -> {
            String type = (String) r.get("target_type");
            String targetId = (String) r.get("target_id");
            Target t = resolve(type, targetId).orElse(new Target(null, null, null, null, null, null, true));
            boolean copyHidden = false;
            if (viewer != null && t.channelId() != null && channelGone(t, viewer)) {
                // #376: its channel was deleted. Shown as gone, not hidden, so moderators can close it. #1425: who could
                // read it is gone with the channel, so the copy taken at report time shows only to those who read
                // every space.
                t = new Target(t.clubId(), t.channelId(), t.conversationId(), t.authorId(), null, null, true);
                UUID club = (UUID) r.get("club_id");
                copyHidden = club == null || !authorization.hasPermission(club, viewer, ClubPermission.SPACE_ACCESS_ALL);
            } else if (viewer != null && t.channelId() != null && !canRead(viewer, t)) {
                return null;
            }
            return new ReportView((UUID) r.get("id"), type, targetId, (UUID) r.get("club_id"),
                authors.get((UUID) r.get("target_author_id")), (String) r.get("reason"), (String) r.get("details"),
                t.excerpt(), t.link(), t.deleted(), ((Timestamp) r.get("created_at")).toInstant(), (String) r.get("picture_url"),
                r.get("sent_to_admins_at") != null || Boolean.TRUE.equals(r.get("sent_any")),
                copyHidden ? null : snapshot(r, t));
        }).filter(java.util.Objects::nonNull).toList();
    }
}
