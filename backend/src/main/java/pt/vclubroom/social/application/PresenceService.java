package pt.vclubroom.social.application;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.social.api.Presence;

/**
 * Presence like Discord's (E32-S06). The app sends a heartbeat every minute while open, saying whether its person is
 * active; Redis keeps the last one for HEARTBEAT_TTL, shared by every backend instance. No heartbeat: offline. Idle
 * (no input for 10 minutes, decided by the app): away. On top, what people chose: Busy (shown busy, notifications not
 * emailed) or Invisible (shown offline), and a custom status. Nothing shows across a block, either way.
 */
@Service
public class PresenceService implements Presence {

    private final pt.vclubroom.realtime.api.RealtimePublisher realtime;

    static final Duration HEARTBEAT_TTL = Duration.ofSeconds(150);
    static final int MAX_LOOKUP = 100;
    private static final String KEY = "presence:";
    /** Everyone's last heartbeat, scored by time: who's around, in one lookup (E32-S05). */
    private static final String RECENT = "presence-recent";
    static final int ACTIVE_LIMIT = 50;

    private final StringRedisTemplate redis;
    private final NamedParameterJdbcTemplate jdbc;
    private final Blocks blocks;
    private final pt.vclubroom.identity.api.UserDirectory users;
    private final Clock clock;

    PresenceService(StringRedisTemplate redis, NamedParameterJdbcTemplate jdbc, Blocks blocks, pt.vclubroom.identity.api.UserDirectory users,
                    Clock clock,
                    pt.vclubroom.realtime.api.RealtimePublisher realtime) {
        this.realtime = realtime;
        this.users = users;
        this.redis = redis;
        this.jdbc = jdbc;
        this.blocks = blocks;
        this.clock = clock;
    }

    /** The app is open; active: its person used it in the last 10 minutes. */
    public void heartbeat(UUID me, boolean active) {
        redis.opsForValue().set(KEY + me, active ? "active" : "idle", HEARTBEAT_TTL);
        long now = clock.millis();
        redis.opsForZSet().add(RECENT, me.toString(), now);
        redis.opsForZSet().removeRangeByScore(RECENT, 0, now - HEARTBEAT_TTL.toMillis());
    }

    /**
     * Who's around now (E32-S05), most recent first: people with a heartbeat, minus the invisible and anyone across a
     * block. Myself left out.
     */
    @Transactional(readOnly = true)
    public List<ActivePerson> activeNow(UUID me) {
        long now = clock.millis();
        var recent = redis.opsForZSet().reverseRangeByScore(RECENT, now - HEARTBEAT_TTL.toMillis(), Double.MAX_VALUE, 0, ACTIVE_LIMIT * 2L);
        if (recent == null || recent.isEmpty()) {
            return List.of();
        }
        List<UUID> ids = recent.stream().map(UUID::fromString).filter(id -> !id.equals(me)).toList();
        List<PresenceView> around = of(me, ids).stream().filter(p -> !"OFFLINE".equals(p.state())).limit(ACTIVE_LIMIT).toList();
        var people = users.findByIds(around.stream().map(PresenceView::userId).toList());
        return around.stream().filter(p -> people.containsKey(p.userId())).map(p -> new ActivePerson(people.get(p.userId()), p)).toList();
    }

    @Transactional(readOnly = true)
    public MyStatus myStatus(UUID me) {
        return statuses(List.of(me)).getOrDefault(me, new MyStatus("AUTO", null, null, null));
    }

    @Transactional
    public MyStatus change(UUID me, MyStatus status) {
        String mode = status == null || status.mode() == null ? "AUTO" : status.mode();
        if (!Set.of("AUTO", "BUSY", "INVISIBLE").contains(mode)) {
            throw new InvalidRequestException("STATUS_MODE_INVALID", "Choose online, busy or invisible.");
        }
        String text = status == null || status.text() == null || status.text().isBlank() ? null : status.text().strip();
        String emoji = status == null || status.emoji() == null || status.emoji().isBlank() ? null : status.emoji().strip();
        if (text != null && text.codePointCount(0, text.length()) > 80) {
            throw new InvalidRequestException("STATUS_TEXT_TOO_LONG", "A status has up to 80 characters.");
        }
        if (emoji != null && !pt.vclubroom.shared.text.Emoji.isSingle(emoji)) {
            throw new InvalidRequestException("STATUS_EMOJI_INVALID", "Pick one emoji.");
        }
        Instant expires = text == null && emoji == null ? null : status.expiresAt();
        Instant busyUntil = "BUSY".equals(mode) ? busyUntil(status, myStatus(me)) : null;
        jdbc.update("""
            insert into social.statuses (user_id, mode, text, emoji, expires_at, busy_until) values (:me, :mode, :text, :emoji, :expires, :busy)
            on conflict (user_id) do update set mode = excluded.mode, text = excluded.text, emoji = excluded.emoji,
                                                expires_at = excluded.expires_at, busy_until = excluded.busy_until""",
            new MapSqlParameterSource("me", me).addValue("mode", mode).addValue("text", text).addValue("emoji", emoji)
                .addValue("expires", expires == null ? null : Timestamp.from(expires))
                .addValue("busy", busyUntil == null ? null : Timestamp.from(busyUntil)));
        return myStatus(me);
    }

    /**
     * U-18: when Busy ends: from the duration (default the next 04:00 Lisbon), or the time given (null = until turned
     * off). #1575: with neither, a Busy already on keeps its end, so saving it again doesn't cut it short.
     */
    private Instant busyUntil(MyStatus status, MyStatus current) {
        String duration = status == null ? null : status.duration();
        Instant now = clock.instant();
        if (duration == null) {
            if (status != null && status.busyUntil() != null) {
                return status.busyUntil();
            }
            return current != null && "BUSY".equals(current.mode()) ? current.busyUntil() : nextFourAm(now);
        }
        return switch (duration) {
            case "1H" -> now.plus(java.time.Duration.ofHours(1));
            case "4H" -> now.plus(java.time.Duration.ofHours(4));
            case "UNTIL_TURNED_OFF" -> null;
            case "UNTIL_4AM" -> nextFourAm(now);
            case "TOMORROW_18" -> tomorrowAtSixPm(now);                         // #1575
            default -> throw new InvalidRequestException("BUSY_DURATION_INVALID", "Choose For 1 hour, For 4 hours, Until 04:00, Until tomorrow at 18:00 or Until I turn it off.");
        };
    }

    /**
     * #1575: 18:00 in Lisbon on the day after the club day ("Until tomorrow at 18:00"). The club day turns at 04:00
     * Lisbon, as Busy's default end does (U-04): picked at 01:30 on Tuesday, it's still Monday's, so Tuesday at 18:00.
     */
    static Instant tomorrowAtSixPm(Instant now) {
        java.time.ZoneId lisbon = java.time.ZoneId.of("Europe/Lisbon");
        java.time.LocalDate clubDay = now.atZone(lisbon).toLocalDateTime().minusHours(4).toLocalDate();
        return clubDay.plusDays(1).atTime(18, 0).atZone(lisbon).toInstant();
    }

    static Instant nextFourAm(Instant now) {
        java.time.ZoneId lisbon = java.time.ZoneId.of("Europe/Lisbon");
        java.time.ZonedDateTime at = now.atZone(lisbon).toLocalDate().atTime(4, 0).atZone(lisbon);
        return at.toInstant().isAfter(now) ? at.toInstant() : at.plusDays(1).toInstant();
    }

    /** U-18: Busy that has run out ends, and its owner's open tabs hear it at once (the menu and banner update). */
    @org.springframework.scheduling.annotation.Scheduled(fixedDelayString = "${app.presence.busy-check:PT30S}")
    @Transactional
    public void endExpiredBusy() {
        List<UUID> ended = jdbc.queryForList("""
            update social.statuses set mode = 'AUTO', busy_until = null where mode = 'BUSY' and busy_until <= :now returning user_id""",
            new MapSqlParameterSource("now", Timestamp.from(clock.instant())), UUID.class);
        for (UUID id : ended) {
            realtime.toUser(id, "/queue/status", "status.changed", myStatus(id));
        }
    }

    /** Presence of up to 100 people as I see them (myself included, as others see me). */
    @Transactional(readOnly = true)
    public List<PresenceView> of(UUID me, Collection<UUID> userIds) {
        List<UUID> ids = userIds.stream().distinct().limit(MAX_LOOKUP).toList();
        if (ids.isEmpty()) {
            return List.of();
        }
        Set<UUID> hidden = new HashSet<>(blocks.blockedBy(me));
        hidden.addAll(blocks.blockersOf(me));
        List<String> beats = redis.opsForValue().multiGet(ids.stream().map(id -> KEY + id).toList());
        Map<UUID, MyStatus> chosen = statuses(ids);
        Set<UUID> friends = friendsAmong(me, ids);
        List<PresenceView> views = new ArrayList<>();
        for (int i = 0; i < ids.size(); i++) {
            UUID id = ids.get(i);
            String beat = beats == null ? null : beats.get(i);
            MyStatus status = chosen.getOrDefault(id, new MyStatus("AUTO", null, null, null));
            if (hidden.contains(id) || "INVISIBLE".equals(status.mode())) {
                views.add(new PresenceView(id, "OFFLINE", null, null, null, null));
                continue;
            }
            boolean busy = "BUSY".equals(status.mode());
            boolean friend = friends.contains(id);
            // #1190 (U-177 A, FC-10), as Rust's presence: with the app closed, friends still see Busy, and only friends
            // (and you) see when it ends
            String state = beat == null ? (busy && friend ? "BUSY" : "OFFLINE")
                : busy ? "BUSY" : "active".equals(beat) ? "ONLINE" : "AWAY";
            Instant until = "BUSY".equals(state) && friend ? status.busyUntil() : null;
            views.add(new PresenceView(id, state, status.text(), status.emoji(), status.expiresAt(), until));
        }
        return views;
    }

    /** Who among {@code ids} is my friend; myself too (my own Busy end is mine to see). Rust's friends_among. */
    private Set<UUID> friendsAmong(UUID me, List<UUID> ids) {
        Set<UUID> friends = new HashSet<>(jdbc.queryForList("""
            select case when user_a = :me then user_b else user_a end from social.friendships
            where (user_a = :me and user_b in (:ids)) or (user_b = :me and user_a in (:ids))""",
            new MapSqlParameterSource("me", me).addValue("ids", ids), UUID.class));
        friends.add(me);
        return friends;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean showsTyping(UUID userId) {
        return !"INVISIBLE".equals(myStatus(userId).mode()) && typingShown(userId);
    }

    /** E40-S01: Settings › Privacy › "Show when I'm typing" (on unless turned off). */
    @Transactional(readOnly = true)
    public boolean typingShown(UUID me) {
        return jdbc.getJdbcTemplate().query("select show_typing from social.settings where user_id = ?",
            (rs, n) -> rs.getBoolean(1), me).stream().findFirst().orElse(true);
    }

    @Transactional
    public boolean showTyping(UUID me, boolean show) {
        jdbc.getJdbcTemplate().update("""
            insert into social.settings (user_id, show_typing) values (?, ?)
            on conflict (user_id) do update set show_typing = excluded.show_typing""", me, show);
        return show;
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> busy(Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(jdbc.queryForList(
            "select user_id from social.statuses where mode = 'BUSY' and (busy_until is null or busy_until > :now) and user_id in (:ids)",
            new MapSqlParameterSource("ids", userIds).addValue("now", Timestamp.from(clock.instant())), UUID.class));
    }

    /** Chosen statuses, with custom statuses past their expiry left out. */
    private Map<UUID, MyStatus> statuses(Collection<UUID> ids) {
        Map<UUID, MyStatus> result = new HashMap<>();
        Instant now = clock.instant();
        jdbc.query("select * from social.statuses where user_id in (:ids)", new MapSqlParameterSource("ids", ids), rs -> {
            Timestamp expires = rs.getTimestamp("expires_at");
            boolean expired = expires != null && !expires.toInstant().isAfter(now);
            Timestamp until = rs.getTimestamp("busy_until");
            boolean busyOver = until != null && !until.toInstant().isAfter(now);               // U-18: even before the job runs
            String mode = "BUSY".equals(rs.getString("mode")) && busyOver ? "AUTO" : rs.getString("mode");
            result.put(rs.getObject("user_id", UUID.class), new MyStatus(mode,
                expired ? null : rs.getString("text"), expired ? null : rs.getString("emoji"),
                expired || expires == null ? null : expires.toInstant(), "BUSY".equals(mode) && until != null ? until.toInstant() : null, null));
        });
        return result;
    }
}
