package pt.vclubroom.social.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;
import pt.vclubroom.forum.api.ForumContent;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/**
 * My feed (E30-S02), newest first, as the owner decided: posts and events in my clubs that I can read; new clubs; and
 * my friends' activity when they share it (joining a club; posting or creating an event in a public space). Nothing of
 * my own, nothing by people I blocked or who blocked me, each item once.
 */
@Service
public class FeedService {

    static final int PAGE = 30;
    /** Rows read per page before the access filters (some fall out: spaces I can't read). */
    private static final int READ_AHEAD = 4;

    /**
     * #1119 (CE-4): an event shows under its current title, and not at all once cancelled or gone (the calendar's own
     * table, read as the feed reads clubs' spaces). #1246 (R9V-4, CR-1, HC-8): likewise a post shows as it is now, its
     * title and excerpt, and not at all once deleted or removed; a join, only while the person is still in the club.
     */
    private static final String CANDIDATES = """
        select a.id, a.kind, a.actor_id, a.club_id, a.space_id, a.target_id, a.at,
               case a.kind when 'SCHEDULED_EVENT' then e.title when 'POSTED' then p.title else a.title end as title,
               case when a.kind = 'POSTED' then left(p.body, 200) else a.excerpt end as excerpt
        from social.activities a
        left join social.settings s on s.user_id = a.actor_id
        left join calendar.events e on a.kind = 'SCHEDULED_EVENT' and e.id = a.target_id
        left join forum.posts p on a.kind = 'POSTED' and p.id = a.target_id
        where a.at < :before and a.actor_id <> :me
          and (a.kind <> 'SCHEDULED_EVENT' or e.status = 'SCHEDULED')
          and (a.kind <> 'POSTED' or p.status = 'PUBLISHED')
          and (a.kind <> 'JOINED_CLUB'
               or exists (select 1 from membership.memberships m where m.id = a.target_id and m.status = 'ACTIVE'))
          and not (a.actor_id = any(cast(:hidden as uuid[])))
          and exists (select 1 from identity.users u where u.id = a.actor_id and u.status = 'ACTIVE' and u.merged_into is null)
          and ((a.kind in ('POSTED', 'SCHEDULED_EVENT') and a.club_id = any(cast(:clubs as uuid[])))
               or (a.kind = 'NEW_CLUB' and exists (select 1 from club.clubs c where c.id = a.club_id and c.status = 'ACTIVE'))
               or (a.actor_id = any(cast(:friends as uuid[])) and not (a.kind = 'JOINED_CLUB'
                   and (a.private_join or (a.closed_join and not coalesce(s.share_closed_club_joins, false))))))
        order by a.at desc, a.id
        limit :limit
        """;

    private final NamedParameterJdbcTemplate jdbc;
    private final FriendService friends;
    private final Blocks blocks;
    private final ClubAuthorization memberships;
    private final ClubCatalog clubs;
    private final SpaceAccessPolicy access;
    private final UserDirectory users;
    private final ForumContent forum;
    private final Clock clock;

    FeedService(NamedParameterJdbcTemplate jdbc, FriendService friends, Blocks blocks, ClubAuthorization memberships,
                ClubCatalog clubs, SpaceAccessPolicy access, UserDirectory users, ForumContent forum, Clock clock) {
        this.forum = forum;
        this.jdbc = jdbc;
        this.friends = friends;
        this.blocks = blocks;
        this.memberships = memberships;
        this.clubs = clubs;
        this.access = access;
        this.users = users;
        this.clock = clock;
    }

    private record Row(UUID id, String kind, UUID actorId, UUID clubId, UUID spaceId, UUID targetId, String title,
                       String excerpt, Instant at) { }

    @Transactional(readOnly = true)
    public FeedPage feed(UUID me, Instant before) {
        Set<UUID> myClubs = memberships.clubIdsOf(me);
        Set<UUID> sharingFriends = sharing(friends.friends(me).stream().map(f -> f.person().id()).collect(Collectors.toSet()));
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        Actor viewer = new Actor(me, false);
        Actor anyone = new Actor(new UUID(0, 0), false);                // signed in, member of nothing: what's public

        List<FeedItem> items = new ArrayList<>();
        Instant cursor = before == null ? clock.instant() : before;
        boolean more = true;
        while (items.size() < PAGE && more) {                           // a few rounds at most: most rows pass
            List<Row> rows = jdbc.query(CANDIDATES, new MapSqlParameterSource("before", Timestamp.from(cursor)).addValue("me", me)
                    .addValue("hidden", array(hidden)).addValue("clubs", array(myClubs)).addValue("friends", array(sharingFriends))
                    .addValue("limit", PAGE * READ_AHEAD),
                (rs, n) -> new Row(rs.getObject("id", UUID.class), rs.getString("kind"), rs.getObject("actor_id", UUID.class),
                    rs.getObject("club_id", UUID.class), rs.getObject("space_id", UUID.class), rs.getObject("target_id", UUID.class),
                    rs.getString("title"), "POSTED".equals(rs.getString("kind")) ? excerpt(rs.getString("excerpt")) : rs.getString("excerpt"),
                    rs.getTimestamp("at").toInstant()));
            more = rows.size() == PAGE * READ_AHEAD;
            if (rows.isEmpty()) {
                break;
            }
            Set<UUID> spaces = rows.stream().map(Row::spaceId).filter(java.util.Objects::nonNull).collect(Collectors.toSet());
            Set<UUID> readable = access.filterReadableSpaces(viewer, spaces);
            Set<UUID> open = access.filterReadableSpaces(anyone, spaces);
            // #1088: a post also needs its channel to be readable (an archived channel of a readable space isn't).
            Map<UUID, UUID> channelOf = forum.channelsOf(rows.stream().filter(r -> "POSTED".equals(r.kind()))
                .map(Row::targetId).collect(Collectors.toSet()));
            Set<UUID> readableChannels = access.filterReadableChannels(viewer, channelOf.values());
            Set<UUID> openChannels = access.filterReadableChannels(anyone, channelOf.values());
            Map<UUID, ClubSnapshot> clubById = clubs.findByIds(rows.stream().map(Row::clubId).collect(Collectors.toSet()));
            Map<UUID, UserSummary> people = users.findByIds(rows.stream().map(Row::actorId).collect(Collectors.toSet()));
            for (Row row : rows) {
                cursor = row.at();
                boolean mine = myClubs.contains(row.clubId());
                boolean friend = sharingFriends.contains(row.actorId());
                boolean shown = switch (row.kind()) {
                    case "NEW_CLUB" -> true;
                    case "JOINED_CLUB" -> friend;
                    case "POSTED" -> {
                        UUID channel = channelOf.get(row.targetId());
                        yield channel != null && ((mine && readable.contains(row.spaceId()) && readableChannels.contains(channel))
                            || (friend && open.contains(row.spaceId()) && openChannels.contains(channel)));
                    }
                    default -> (mine && readable.contains(row.spaceId())) || (friend && open.contains(row.spaceId()));
                };
                ClubSnapshot club = clubById.get(row.clubId());
                if (shown && club != null && items.size() < PAGE) {
                    items.add(new FeedItem(row.id(), row.kind(), people.get(row.actorId()), club.id(), club.slug(), club.name(),
                        row.targetId(), row.title(), row.excerpt(), link(row, club), row.at(), friend));
                }
            }
        }
        Instant next = items.size() == PAGE ? items.getLast().at() : null;
        return new FeedPage(items, next);
    }

    /** A post's excerpt as it was made when posted (Rust's posts::excerpt): up to 140 characters, else 139 and "…" (PT-12). */
    static String excerpt(String body) {
        return body == null || body.codePointCount(0, body.length()) <= 140 ? body
            : body.substring(0, body.offsetByCodePoints(0, 139)) + "…";              // never half an emoji
    }

    /** Friends who share their activity (no row: they do, as decided). */
    private Set<UUID> sharing(Set<UUID> friendIds) {
        if (friendIds.isEmpty()) {
            return Set.of();
        }
        Set<UUID> off = new HashSet<>(jdbc.queryForList("""
            select user_id from social.settings where not share_activity and user_id = any(cast(:ids as uuid[]))""",
            new MapSqlParameterSource("ids", array(friendIds)), UUID.class));
        Set<UUID> on = new HashSet<>(friendIds);
        on.removeAll(off);
        return on;
    }

    private static String link(Row row, ClubSnapshot club) {
        return switch (row.kind()) {
            case "POSTED" -> AppLinks.post(row.targetId());
            case "SCHEDULED_EVENT" -> AppLinks.event(row.targetId());
            default -> AppLinks.clubPublicPage(club.slug());             // a join, a new club: its public page
        };
    }

    private static String array(Set<UUID> ids) {
        return "{" + ids.stream().map(UUID::toString).collect(Collectors.joining(",")) + "}";
    }
}
