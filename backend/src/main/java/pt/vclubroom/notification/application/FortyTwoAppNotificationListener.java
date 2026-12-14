package pt.vclubroom.notification.application;

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import java.util.Set;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;

import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.events.FortyTwoAppRecovered;
import pt.vclubroom.identity.events.FortyTwoAppRefused;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/**
 * #1363 (LG-2, admin-console AC-15): 42 refusing Clubroom's app tells every admin at once, bell and email (locked); the
 * check sends it at most once an hour. Recovering sends nothing new: the bell item reads "Fixed at {HH:mm}." The
 * FORTY_TWO_APP_ family is shared with #1361's secret expiry notices (which take precedence once the secret's end
 * date has passed: never both).
 */
@Component
class FortyTwoAppNotificationListener {

    static final String TITLE = "42 is refusing Clubroom's app";

    private final NotificationDispatcher dispatcher;
    private final UserDirectory users;
    private final JdbcTemplate jdbc;
    private final DateTimeFormatter time;

    FortyTwoAppNotificationListener(NotificationDispatcher dispatcher, UserDirectory users, JdbcTemplate jdbc,
                                    @Value("${app.calendar.display-zone:Europe/Lisbon}") ZoneId zone) {
        this.dispatcher = dispatcher;
        this.users = users;
        this.jdbc = jdbc;
        this.time = DateTimeFormatter.ofPattern("HH:mm").withZone(zone);
    }

    static String dedupKey(java.time.Instant since) {
        return NotificationType.FORTY_TWO_APP_REJECTED.name() + ":" + since;
    }

    @ApplicationModuleListener
    void on(FortyTwoAppRefused e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.FORTY_TWO_APP_REJECTED, TITLE,
            "Since " + time.format(e.since()) + ", nobody can log in with 42 and the 42 sync is paused. If someone replaced "
                + "or revoked the secret in the 42 intra, paste the current one in Settings › 42 app.",
            AppLinks.adminFortyTwoApp(), Map.of("since", e.since().toString()), dedupKey(e.since())),
            Set.copyOf(users.adminIds()), true);
    }

    /** No "fixed" email: the bell item says it, and an email not yet sent isn't sent any more. */
    @ApplicationModuleListener
    void on(FortyTwoAppRecovered e) {
        jdbc.update("""
            update notification.notifications set body = ?, email_requested = email_sent_at is not null
            where type = ? and dedup_key = ?""",
            "Fixed at " + time.format(e.at()) + ".", NotificationType.FORTY_TWO_APP_REJECTED.name(), dedupKey(e.refusedSince()));
    }
}
