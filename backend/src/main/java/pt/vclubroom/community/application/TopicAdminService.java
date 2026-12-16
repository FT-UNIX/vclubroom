package pt.vclubroom.community.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Admin › Community (E32-S01): admins add, rename, reorder and archive topics. An archived topic takes no new posts
 * and leaves the tab; its posts stay readable by link. Routes are under /api/admin, so only admins reach them.
 */
@Service
public class TopicAdminService {

    public record AdminTopicView(UUID id, String slug, String name, String description, int position, boolean archived) { }

    private final NamedParameterJdbcTemplate jdbc;
    private final Clock clock;

    TopicAdminService(NamedParameterJdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<AdminTopicView> all() {
        return jdbc.query("select * from community.topics order by archived_at nulls first, position, name", (rs, n) -> new AdminTopicView(
            rs.getObject("id", UUID.class), rs.getString("slug"), rs.getString("name"), rs.getString("description"),
            rs.getInt("position"), rs.getTimestamp("archived_at") != null));
    }

    @Transactional
    public AdminTopicView create(String name, String description) {
        String clean = name(name);
        String slug = clean.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("(^-|-$)", "");
        if (slug.isEmpty() || Boolean.TRUE.equals(jdbc.queryForObject("select exists (select 1 from community.topics where slug = :slug)",
                new MapSqlParameterSource("slug", slug), Boolean.class))) {
            throw new BusinessRuleException("COMMUNITY_TOPIC_EXISTS", "There's already a topic with that name.");
        }
        UUID id = UUID.randomUUID();
        jdbc.update("""
            insert into community.topics (id, slug, name, description, position, created_at)
            values (:id, :slug, :name, :description, (select coalesce(max(position), -1) + 1 from community.topics), :at)""",
            new MapSqlParameterSource("id", id).addValue("slug", slug).addValue("name", clean).addValue("description", description(description))
                .addValue("at", Timestamp.from(clock.instant())));
        return find(id);
    }

    /** Renames, describes, moves (position) or archives a topic; the slug, used in links, stays. */
    @Transactional
    public AdminTopicView update(UUID id, String name, String description, Integer position, Boolean archived) {
        AdminTopicView topic = find(id);
        jdbc.update("""
            update community.topics set name = :name, description = :description, position = :position,
                   archived_at = case when :archived then coalesce(archived_at, :at) else null end
            where id = :id""",
            new MapSqlParameterSource("id", id).addValue("name", name == null ? topic.name() : name(name))
                .addValue("description", description == null ? topic.description() : description(description))
                .addValue("position", position == null ? topic.position() : position)
                .addValue("archived", archived == null ? topic.archived() : archived)
                .addValue("at", Timestamp.from(clock.instant())));
        return find(id);
    }

    private AdminTopicView find(UUID id) {
        return all().stream().filter(t -> t.id().equals(id)).findFirst()
            .orElseThrow(() -> new NotFoundException("COMMUNITY_TOPIC_NOT_FOUND", "This topic isn't available."));
    }

    private static String name(String name) {
        String clean = name == null ? "" : name.strip();
        if (clean.isEmpty() || clean.length() > 40) {
            throw new InvalidRequestException("COMMUNITY_TOPIC_NAME", "A topic's name has 1 to 40 characters.");
        }
        return clean;
    }

    private static String description(String description) {
        String clean = description == null ? null : description.strip();
        if (clean != null && clean.length() > 200) {
            throw new InvalidRequestException("COMMUNITY_TOPIC_DESCRIPTION", "A description has up to 200 characters.");
        }
        return clean == null || clean.isEmpty() ? null : clean;
    }
}
