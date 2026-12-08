package pt.vclubroom.shared.outbox;

import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Delivers the events the Rust backend raised for this one (outbox.messages, target 'java'; E61-S03) as
 * {@link BridgeEvent}s. Every instance polls; FOR UPDATE SKIP LOCKED keeps two from taking the same row.
 *
 * <p>Each row is published and marked delivered in one transaction. Spring Modulith records the publication for every
 * {@code @ApplicationModuleListener} in that transaction, so the commit that marks the row delivered is the commit
 * that records the publication: a row counts as delivered once Modulith has it, and Modulith's own resubmission
 * (EventPublicationMaintenance) retries a listener that fails. That makes this side at least once too. A row whose
 * publishing fails is due again after a backoff, and a dead letter after app.outbox.max-attempts.
 */
@Component
@ConditionalOnProperty(name = "app.outbox.consumer-enabled", havingValue = "true", matchIfMissing = true)
class OutboxPoller {

    private static final Logger log = LoggerFactory.getLogger(OutboxPoller.class);

    private final NamedParameterJdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final ApplicationEventPublisher events;
    private final int batch;
    private final int maxAttempts;

    OutboxPoller(NamedParameterJdbcTemplate jdbc, TransactionTemplate tx, ApplicationEventPublisher events,
                 @Value("${app.outbox.batch:50}") int batch, @Value("${app.outbox.max-attempts:10}") int maxAttempts) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.events = events;
        this.batch = batch;
        this.maxAttempts = maxAttempts;
    }

    @Scheduled(fixedDelayString = "${app.outbox.poll-interval:PT1S}", initialDelayString = "${app.outbox.poll-interval:PT1S}")
    void deliverDue() {
        try {
            for (int i = 0; i < batch && tx.execute(status -> deliverOne()) != null; i++) {
                // one row per transaction, until none is due or a batch is done
            }
        } catch (RuntimeException e) {
            log.warn("outbox: couldn't deliver", e);                        // the database; the next tick tries again
        }
    }

    /** The next due row, published and marked delivered; null when none is due. A failure marks it for a retry. */
    private Row deliverOne() {
        List<Row> due = jdbc.query("""
            select id, kind, payload::text as payload, attempts from outbox.messages
            where target = 'java' and delivered_at is null and dead_at is null and available_at <= now()
            order by available_at limit 1 for update skip locked
            """, new MapSqlParameterSource(),
            (rs, n) -> new Row(rs.getObject("id", UUID.class), rs.getString("kind"), rs.getString("payload"), rs.getInt("attempts")));
        if (due.isEmpty()) {
            return null;
        }
        Row row = due.getFirst();
        try {
            events.publishEvent(new BridgeEvent(row.id(), row.kind(), row.payload()));
            jdbc.update("update outbox.messages set delivered_at = now(), attempts = attempts + 1, last_error = null where id = :id",
                new MapSqlParameterSource("id", row.id()));
        } catch (RuntimeException e) {
            int attempt = row.attempts() + 1;
            log.warn("outbox: {} {} failed (attempt {})", row.kind(), row.id(), attempt, e);
            jdbc.update("""
                update outbox.messages set attempts = :attempt, last_error = :error,
                    available_at = now() + make_interval(secs => :backoff),
                    dead_at = case when :dead then now() end
                where id = :id
                """, new MapSqlParameterSource("id", row.id()).addValue("attempt", attempt)
                .addValue("error", String.valueOf(e.getMessage())).addValue("backoff", (double) backoff(attempt).toSeconds())
                .addValue("dead", attempt >= maxAttempts));
        }
        return row;
    }

    /** As the Rust consumer's: 2, 4, 8 … seconds, at most 10 minutes. */
    static Duration backoff(int attempt) {
        return Duration.ofSeconds(Math.min(1L << Math.min(Math.max(attempt, 1), 10), 600));
    }

    private record Row(UUID id, String kind, String payload, int attempts) {
    }
}
