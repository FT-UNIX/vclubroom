package pt.vclubroom.notification.application;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.outbox.OutboxWriter;

/**
 * How to tell people (notification.md §8). Since E61-S08 the Rust backend does it: each call becomes a
 * {@code notify.requested} outbox row (at most 500 recipients each), and Rust applies blocks, Busy and preferences,
 * inserts the rows, pushes them live and sends the emails. The listeners still decide what to say and to whom.
 *
 * <p>{@code app.notifications.dispatch=direct} keeps the fan-out here (preferences, one idempotent batch insert, a
 * live push to those whose row was really inserted). Only the Java tests use it: they check what each listener
 * says, which they read from the rows. Deployments always hand off to Rust.
 */
@Service
public class NotificationDispatcher {

    private static final String INSERT = """
        insert into notification.notifications
            (id, recipient_id, type, title, body, link, data, dedup_key, in_app, email_requested, created_at)
        values (?, ?, ?, ?, ?, ?, cast(? as jsonb), ?, ?, ?, ?)
        on conflict (recipient_id, dedup_key) do nothing
        """;

    private final JdbcTemplate jdbc;
    private final Blocks blocks;
    private final PreferenceService preferences;
    private final pt.vclubroom.social.api.Presence presence;
    private final RealtimePublisher realtime;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final OutboxWriter outbox;
    private final boolean direct;

    /** The Rust handler's kind (backend-rs/crates/areas/notify). */
    static final String REQUESTED = "notify.requested";
    /** Recipients per outbox row, as Rust's notify::dispatch::CHUNK. */
    static final int CHUNK = 500;

    NotificationDispatcher(JdbcTemplate jdbc, Blocks blocks, PreferenceService preferences, pt.vclubroom.social.api.Presence presence,
                           RealtimePublisher realtime, ObjectMapper objectMapper, Clock clock, OutboxWriter outbox,
                           @Value("${app.notifications.dispatch:outbox}") String dispatch) {
        this.outbox = outbox;
        this.direct = "direct".equals(dispatch);
        this.presence = presence;
        this.jdbc = jdbc;
        this.blocks = blocks;
        this.preferences = preferences;
        this.realtime = realtime;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    /**
     * #1080 (MO-14), as Rust's notify::withdrawn::unsaid: an Undo takes back the notice it undoes while its reader can't
     * have seen it: a request not delivered yet leaves the outbox (first, so a delivery committing meanwhile is waited
     * for and then found), and a stored notice with that exact key goes only while unread, its email neither sent nor
     * being sent, and no push of it sent; its unsent pushes with it. None taken back: it may have been seen.
     */
    @Transactional
    public int unsaid(String dedupKey) {
        int queued = jdbc.update("""
            delete from outbox.messages where kind = 'notify.requested' and delivered_at is null
            and payload -> 'draft' ->> 'dedupKey' = ?""", dedupKey);
        var unseen = jdbc.queryForList("""
            select n.id from notification.notifications n
            where n.dedup_key = ? and n.read_at is null and n.email_sent_at is null
              and (n.email_claimed_until is null or n.email_claimed_until < now())
              and not exists (select 1 from notification.push_deliveries d where d.notification_id = n.id and d.sent_at is not null)
            for update""", java.util.UUID.class, dedupKey);
        int gone = 0;
        for (var id : unseen) {
            jdbc.update("delete from notification.push_deliveries where notification_id = ?", id);
            gone += jdbc.update("delete from notification.notifications where id = ?", id);
        }
        return queued + gone;
    }

    /**
     * Something someone did (actorId): nobody who blocked them hears of it (E25-S01; blocking is silent, so the actor
     * isn't told either).
     */
    @Transactional
    public void dispatch(NotificationDraft draft, Collection<UUID> recipients, UUID actorId) {
        if (!direct) {
            handOff(draft, recipients, actorId, false);
            return;
        }
        dispatch(draft, actorId == null ? recipients
            : recipients.stream().filter(recipient -> !blocks.hasBlocked(recipient, actorId)).toList());
    }

    /** Joins the listener's transaction. */
    @Transactional
    public void dispatch(NotificationDraft draft, Collection<UUID> recipients) {
        dispatch(draft, recipients, false);
    }

    /** throughBusy (U-19): emailed even to people who are Busy, e.g. the reminder of an event they're going to. */
    @Transactional
    public void dispatch(NotificationDraft draft, Collection<UUID> recipients, boolean throughBusy) {
        if (!direct) {
            handOff(draft, recipients, null, throughBusy);
            return;
        }
        if (recipients.isEmpty()) {
            return;
        }
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        String data = toJson(draft.data());
        List<Object[]> rows = new ArrayList<>();
        List<NotificationView> views = new ArrayList<>();
        List<UUID> viewRecipients = new ArrayList<>();
        java.util.Set<UUID> busy = presence.busy(recipients);                 // E32-S06: Busy means no email meanwhile, but support and security
        preferences.effective(recipients, draft.type()).forEach((userId, preference) -> {
            boolean held = !throughBusy && busy.contains(userId) && draft.type().heldByBusy();     // U-19, FC-3 (#1178)
            var p = held ? new PreferenceService.Effective(preference.inApp(), false) : preference;
            if (!p.inApp() && !p.email()) {
                return;                                                   // this person muted the type
            }
            UUID id = UUID.randomUUID();
            rows.add(new Object[] {id, userId, draft.type().name(), draft.title(), draft.body(), draft.link(), data,
                draft.dedupKey(), p.inApp(), p.email(), Timestamp.from(now)});
            views.add(p.inApp() ? new NotificationView(id, draft.type(), draft.title(), draft.body(), draft.link(), false, now) : null);
            viewRecipients.add(userId);
        });
        int[] inserted = jdbc.batchUpdate(INSERT, rows);
        for (int i = 0; i < inserted.length; i++) {
            if (inserted[i] > 0 && views.get(i) != null) {                // 0: already there (a redelivery)
                realtime.toUser(viewRecipients.get(i), "/queue/notifications", "notification.created", views.get(i));
            }
        }
    }

    /** Rust's notify::Request, in the listener's transaction: told exactly when the change commits. */
    private void handOff(NotificationDraft draft, Collection<UUID> recipients, UUID actorId, boolean throughBusy) {
        List<UUID> all = List.copyOf(new java.util.LinkedHashSet<>(recipients));
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("type", draft.type().name());
        d.put("title", draft.title());
        d.put("body", draft.body());
        d.put("link", draft.link());
        d.put("data", draft.data() == null ? Map.of() : draft.data());
        d.put("dedupKey", draft.dedupKey());
        for (int from = 0; from < all.size(); from += CHUNK) {
            Map<String, Object> request = new LinkedHashMap<>();
            request.put("draft", d);
            request.put("recipients", all.subList(from, Math.min(all.size(), from + CHUNK)));
            request.put("actorId", actorId);
            request.put("throughBusy", throughBusy);
            outbox.write(OutboxWriter.Target.RUST, REQUESTED, request);
        }
    }

    private String toJson(Map<String, Object> data) {
        try {
            return objectMapper.writeValueAsString(data == null ? Map.of() : data);
        } catch (JacksonException e) {
            throw new IllegalArgumentException("Notification data not serializable", e);
        }
    }
}
