package pt.vclubroom.report.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.audit.api.AuditTrail;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.report.events.CommunityRulesPublished;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * The community rules (E42-S10): admins publish new versions, every version is kept, /rules shows the newest with its
 * date and "what changed" note. The body is Markdown without the title; the page renders it like posts (no raw HTML).
 */
@Service
public class CommunityRules {

    public static final int MAX_BODY = 20_000;
    public static final int MAX_NOTE = 300;

    /** What /rules shows. */
    public record Current(int version, String body, String note, Instant publishedAt) { }

    /** A row of the admin history; publishedBy is null for the first, approved text. */
    public record VersionSummary(int version, Instant publishedAt, UserSummary publishedBy, String note) { }

    public record Version(int version, String body, String note, Instant publishedAt, UserSummary publishedBy) { }

    private final JdbcTemplate jdbc;
    private final UserDirectory directory;
    private final AuditTrail audit;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    CommunityRules(JdbcTemplate jdbc, UserDirectory directory, AuditTrail audit, ApplicationEventPublisher events, Clock clock) {
        this.jdbc = jdbc;
        this.directory = directory;
        this.audit = audit;
        this.events = events;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public Current current() {
        return jdbc.query("select version, body, note, published_at from report.community_rules order by version desc limit 1",
                (rs, i) -> new Current(rs.getInt(1), rs.getString(2), rs.getString(3), rs.getTimestamp(4).toInstant()))
            .stream().findFirst().orElseThrow(() -> new NotFoundException("RULES_NOT_FOUND", "There are no rules yet."));
    }

    @Transactional(readOnly = true)
    public List<VersionSummary> history(Actor actor) {
        requireAdmin(actor);
        List<Map<String, Object>> rows = jdbc.queryForList(
            "select version, published_at, published_by, note from report.community_rules order by version desc");
        Set<UUID> by = new HashSet<>();
        rows.forEach(r -> { if (r.get("published_by") != null) by.add((UUID) r.get("published_by")); });
        Map<UUID, UserSummary> people = directory.findByIds(by);
        return rows.stream().map(r -> new VersionSummary((Integer) r.get("version"), ((Timestamp) r.get("published_at")).toInstant(),
            r.get("published_by") == null ? null : people.get((UUID) r.get("published_by")),   // the seeded version has none
            (String) r.get("note"))).toList();
    }

    @Transactional(readOnly = true)
    public Version version(Actor actor, int version) {
        requireAdmin(actor);
        return jdbc.query("select body, note, published_at, published_by from report.community_rules where version = ?",
                (rs, i) -> {
                    UUID by = rs.getObject(4, UUID.class);
                    return new Version(version, rs.getString(1), rs.getString(2), rs.getTimestamp(3).toInstant(),
                        by == null ? null : directory.findById(by).orElse(null));
                }, version)
            .stream().findFirst().orElseThrow(() -> new NotFoundException("RULES_VERSION_NOT_FOUND", "This version of the rules isn't available."));
    }

    /**
     * Publishes a new version on top of baseVersion, the one the admin opened; if someone published since, it's refused
     * (RULES_CHANGED) and nothing is lost on the page. A notice to everyone needs a note: "updated" alone says nothing.
     */
    @Transactional
    public Current publish(Actor actor, int baseVersion, String body, String note, boolean tellEveryone) {
        requireAdmin(actor);
        String text = body == null ? "" : body.strip();
        String why = note == null || note.isBlank() ? null : note.strip();
        if (text.isEmpty()) {
            throw new InvalidRequestException("RULES_EMPTY", "The rules can't be empty.");
        }
        if (text.length() > MAX_BODY) {
            throw new InvalidRequestException("RULES_TOO_LONG", "The rules can be up to " + MAX_BODY + " characters.");
        }
        if (why != null && why.length() > MAX_NOTE) {
            throw new InvalidRequestException("RULES_NOTE_TOO_LONG", "The note can be up to " + MAX_NOTE + " characters.");
        }
        if (tellEveryone && why == null) {
            throw new InvalidRequestException("RULES_NOTE_REQUIRED", "Say what changed, so the notice tells people something.");
        }
        Current latest = current();
        if (latest.version() != baseVersion) {
            throw new ConflictException("RULES_CHANGED", "Someone updated the rules since you opened them.");
        }
        if (latest.body().strip().equals(text)) {
            throw new InvalidRequestException("RULES_UNCHANGED", "Nothing changed: edit the rules first.");
        }
        int version = baseVersion + 1;
        Instant now = clock.instant();
        try {
            jdbc.update("insert into report.community_rules (version, body, note, published_by, published_at) values (?, ?, ?, ?, ?)",
                version, text, why, actor.userId(), Timestamp.from(now));
        } catch (DuplicateKeyException e) {                                // two admins at the same moment
            throw new ConflictException("RULES_CHANGED", "Someone updated the rules since you opened them.");
        }
        audit.record(actor.userId(), "RULES_UPDATED", "COMMUNITY_RULES", String.valueOf(version), "Community rules v" + version,
            why == null ? Map.of("version", version, "toldEveryone", tellEveryone)
                : Map.of("version", version, "toldEveryone", tellEveryone, "note", why));
        events.publishEvent(new CommunityRulesPublished(version, why, tellEveryone));
        return new Current(version, text, why, now);
    }

    private static void requireAdmin(Actor actor) {
        if (!actor.admin()) {
            throw new ForbiddenException("PERMISSION_DENIED", "Only admins change the rules.");
        }
    }
}
