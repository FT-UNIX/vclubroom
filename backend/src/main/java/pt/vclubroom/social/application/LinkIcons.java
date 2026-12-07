package pt.vclubroom.social.application;

import java.net.URI;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Icons for profile links (E42-S04). Saving links queues their hosts; a job fetches due hosts a few at a time (any
 * backend instance may run it: hosts are claimed with skip locked and a lease), keeps 32 and 64 px PNGs, refreshes
 * them monthly, and retries failures weekly. A failed refresh keeps the old icon. Until there's one, the app shows its
 * generic link icon; failures stay silent. Hosts nobody links to any more are dropped daily.
 */
@Service
public class LinkIcons {

    /** The network side, kept apart so tests don't fetch anything. */
    public interface Fetcher {
        Optional<Icon> fetch(String host);
    }

    public record Icon(byte[] png32, byte[] png64) { }

    static final Duration REFRESH = Duration.ofDays(30);
    static final Duration RETRY = Duration.ofDays(7);
    static final Duration LEASE = Duration.ofMinutes(10);
    static final int BATCH = 5;
    private static final Logger log = LoggerFactory.getLogger(LinkIcons.class);

    private final NamedParameterJdbcTemplate jdbc;
    private final Fetcher fetcher;
    private final Clock clock;

    LinkIcons(NamedParameterJdbcTemplate jdbc, Fetcher fetcher, Clock clock) {
        this.jdbc = jdbc;
        this.fetcher = fetcher;
        this.clock = clock;
    }

    /** The host of an https link, lower case, or null. */
    public static String hostOf(String url) {
        try {
            String host = URI.create(url).getHost();
            return host == null ? null : host.toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** New hosts are due at once; known ones keep their schedule. */
    @Transactional
    public void queue(Collection<String> hosts) {
        Timestamp now = Timestamp.from(clock.instant());
        hosts.stream().filter(h -> h != null && h.length() <= 253).distinct().forEach(host -> jdbc.update(
            "insert into social.link_icons (host, next_check_at) values (:host, :now) on conflict (host) do nothing",
            new MapSqlParameterSource("host", host).addValue("now", now)));
    }

    /** The icon at 32 or 64 px, when there is one. */
    @Transactional(readOnly = true)
    public Optional<byte[]> icon(String host, int size) {
        String column = size >= 64 ? "icon_64" : "icon_32";
        return jdbc.query("select " + column + " from social.link_icons where host = :host and " + column + " is not null",
            new MapSqlParameterSource("host", host == null ? "" : host.toLowerCase(Locale.ROOT)), (rs, n) -> rs.getBytes(1)).stream().findFirst();
    }

    /** Every 30 s: fetch a few due hosts. The fetches run outside any transaction; each claim is a short lease. */
    @Scheduled(fixedDelayString = "${app.social.link-icons-delay:PT30S}", initialDelayString = "${app.social.link-icons-initial-delay:PT1M}")
    public void fetchDue() {
        for (String host : claimDue()) {
            Optional<Icon> icon;
            try {
                icon = fetcher.fetch(host);
            } catch (RuntimeException e) {
                log.debug("Icon fetch for {} failed: {}", host, e.getMessage());
                icon = Optional.empty();
            }
            store(host, icon);
        }
    }

    List<String> claimDue() {
        Instant now = clock.instant();
        return jdbc.queryForList("""
            update social.link_icons set next_check_at = :lease
            where host in (select host from social.link_icons where next_check_at <= :now order by next_check_at limit :batch for update skip locked)
            returning host""",
            new MapSqlParameterSource("now", Timestamp.from(now)).addValue("lease", Timestamp.from(now.plus(LEASE))).addValue("batch", BATCH),
            String.class);
    }

    void store(String host, Optional<Icon> icon) {
        Instant now = clock.instant();
        var p = new MapSqlParameterSource("host", host).addValue("now", Timestamp.from(now));
        if (icon.isPresent()) {
            jdbc.update("update social.link_icons set icon_32 = :i32, icon_64 = :i64, checked_at = :now, next_check_at = :next where host = :host",
                p.addValue("i32", icon.get().png32()).addValue("i64", icon.get().png64()).addValue("next", Timestamp.from(now.plus(REFRESH))));
        } else {
            jdbc.update("update social.link_icons set checked_at = :now, next_check_at = :next where host = :host",
                p.addValue("next", Timestamp.from(now.plus(RETRY))));
        }
    }

    /** Daily: hosts no profile links to any more. */
    @Scheduled(cron = "${app.social.link-icons-prune-cron:0 41 4 * * *}")
    @Transactional
    public void prune() {
        jdbc.update("""
            delete from social.link_icons i where not exists (
                select 1 from social.profile_looks l, jsonb_array_elements(l.links) e
                where lower(substring(e->>'url' from '^https://([^/:?#]+)')) = i.host)""", new MapSqlParameterSource());
    }
}
