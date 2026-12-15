package pt.vclubroom.ops.application;

import java.time.Instant;
import java.util.List;
import pt.vclubroom.notification.api.EmailBacklog;
import pt.vclubroom.support.api.TrackerBacklog;

/**
 * GET /api/admin/ops: the event outbox per listener, the email outbox, the tracker sync, the API requests the rate limits
 * refused in the last hour (E20-S03), and when it was measured.
 */
public record OpsReport(List<ListenerBacklog> outbox, EmailBacklog emails, TrackerBacklog tickets, long refusedApiRequests,
                        Instant measuredAt, FortyTwoAppHealth fortyTwoApp) {

    /**
     * #1363 (AC-15's "Refused" state): whether 42 accepts Clubroom's app: WORKING, REFUSED or DOWN, since when, and when it
     * was last checked. Null while nothing's known (no 42 app configured, or not checked yet).
     */
    public record FortyTwoAppHealth(String state, Instant since, Instant checkedAt) {
    }
}
