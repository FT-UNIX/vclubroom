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
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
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
 * <p>
 * So an icon shows within seconds rather than at the next run: new hosts are fetched right after the save commits,
 * and common sites (CommonLinkHosts) are fetched ahead when the app starts, and kept.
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

    private final boolean fetchOnSave;
    /**
     * False once backend-rs's media role fetches icons (E61-S07): it is the only container with a way out to other
     * sites, so this one stops seeding, fetching and pruning, and only queues hosts when links are saved.
     */
    private final boolean fetch;

    LinkIcons(NamedParameterJdbcTemplate jdbc, Fetcher fetcher, Clock clock,
              @Value("${app.social.link-icons-fetch-on-save:true}") boolean fetchOnSave,
              @Value("${app.social.link-icons-fetch:true}") boolean fetch) {
        this.jdbc = jdbc;
        this.fetcher = fetcher;
        this.clock = clock;
        this.fetchOnSave = fetchOnSave && fetch;
        this.fetch = fetch;
    }

    /** Common sites, due at once if they're new; their icons are kept (see prune). */
    @EventListener(ApplicationReadyEvent.class)
    public void seedCommon() {
        if (fetch) {
            insert(CommonLinkHosts.HOSTS);
        }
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

    /** New hosts are due at once, and fetched as soon as the save commits; known ones keep their schedule. */
    @Transactional
    public void queue(Collection<String> hosts) {
        List<String> wanted = insert(hosts);
        if (!fetchOnSave || wanted.isEmpty()) {
            return;
        }
        Runnable fetch = () -> Thread.ofVirtual().name("link-icons").start(() -> fetchNow(wanted));
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    fetch.run();
                }
            });
        } else {
            fetch.run();
        }
    }

    private List<String> insert(Collection<String> hosts) {
        Timestamp now = Timestamp.from(clock.instant());
        List<String> wanted = hosts.stream().filter(h -> h != null && h.length() <= 253).map(h -> h.toLowerCase(Locale.ROOT)).distinct().toList();
        wanted.forEach(host -> jdbc.update(
            "insert into social.link_icons (host, next_check_at) values (:host, :now) on conflict (host) do nothing",
            new MapSqlParameterSource("host", host).addValue("now", now)));
        return wanted;
    }

    /** These hosts, if they've never been checked and nobody else is on them: claimed with the same lease as the job. */
    void fetchNow(Collection<String> hosts) {
        Instant now = clock.instant();
        List<String> claimed = jdbc.queryForList("""
            update social.link_icons set next_check_at = :lease
            where host in (select host from social.link_icons where host in (:hosts) and checked_at is null and next_check_at <= :now
                           for update skip locked)
            returning host""",
            new MapSqlParameterSource("hosts", hosts).addValue("now", Timestamp.from(now)).addValue("lease", Timestamp.from(now.plus(LEASE))),
            String.class);
        claimed.forEach(this::fetchAndStore);
    }

    /** Whether this host has been tried at least once: until then, "no icon" only means "not yet". */
    @Transactional(readOnly = true)
    public boolean checked(String host) {
        return Boolean.TRUE.equals(jdbc.query("select checked_at is not null from social.link_icons where host = :host",
            new MapSqlParameterSource("host", host == null ? "" : host.toLowerCase(Locale.ROOT)), (rs, n) -> rs.getBoolean(1)).stream().findFirst().orElse(false));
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
        if (!fetch) {
            return;
        }
        claimDue().forEach(this::fetchAndStore);
    }

    private void fetchAndStore(String host) {
        Optional<Icon> icon;
        try {
            icon = fetcher.fetch(host);
        } catch (RuntimeException e) {
            log.debug("Icon fetch for {} failed: {}", host, e.getMessage());
            icon = Optional.empty();
        }
        store(host, icon);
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

    /** Daily: hosts no profile links to any more, except the common ones. */
    @Scheduled(cron = "${app.social.link-icons-prune-cron:0 41 4 * * *}")
    @Transactional
    public void prune() {
        if (!fetch) {
            return;
        }
        jdbc.update("""
            delete from social.link_icons i where i.host not in (:common) and not exists (
                select 1 from social.profile_looks l, jsonb_array_elements(l.links) e
                where lower(substring(e->>'url' from '^https://([^/:?#]+)')) = i.host)""", new MapSqlParameterSource("common", CommonLinkHosts.HOSTS));
    }
}
