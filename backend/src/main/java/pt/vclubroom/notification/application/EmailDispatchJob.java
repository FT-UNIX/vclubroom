package pt.vclubroom.notification.application;

import java.time.Clock;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.UserContact;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.notification.domain.Notification;
import pt.vclubroom.notification.persistence.NotificationRepository;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Email outbox worker. Safe with N instances (FOR UPDATE SKIP LOCKED); at most 5 attempts with exponential backoff
 * (R-27), so a provider limit (e.g. Resend's 100/day) or an outage doesn't burn all retries at once. A failure is
 * recorded on the row and never reaches the event listeners that created it. Support emails (E17-S03) look different on
 * purpose: their own sender (MAIL_SUPPORT_FROM), subject prefix and wording, so nobody mistakes them for club news.
 */
@Component
@org.springframework.boot.autoconfigure.condition.ConditionalOnProperty(name = "app.mail.dispatch", havingValue = "true", matchIfMissing = true)   // E61-S08: Rust's mail role sends
class EmailDispatchJob {

    private static final Logger log = LoggerFactory.getLogger(EmailDispatchJob.class);
    private static final int BATCH = 50;
    static final int MAX_ATTEMPTS = 8;      // E61-S08: as Rust's notify::email (about 2 hours), so the ops card counts alike

    private final NotificationRepository notifications;
    private final UserDirectory users;
    private final EmailSender emailSender;
    private final Clock clock;
    private final String publicUrl;
    private final String supportFrom;

    EmailDispatchJob(NotificationRepository notifications, UserDirectory users, EmailSender emailSender, Clock clock,
                     @Value("${app.public-url}") String publicUrl, @Value("${app.mail.support-from}") String supportFrom) {
        this.notifications = notifications;
        this.users = users;
        this.emailSender = emailSender;
        this.clock = clock;
        this.publicUrl = publicUrl.replaceAll("/+$", "");
        this.supportFrom = supportFrom;
    }

    @Scheduled(fixedDelayString = "${app.mail.poll-interval:PT30S}", initialDelayString = "${app.mail.poll-interval:PT30S}")
    @Transactional
    public void sendPendingEmails() {
        Instant now = clock.instant();
        for (Notification n : notifications.claimPendingEmails(MAX_ATTEMPTS, now, BATCH)) {
            UserContact contact = users.contactOf(n.recipientId()).orElse(null);
            if (contact == null || (!contact.active() && n.type() != pt.vclubroom.notification.domain.NotificationType.ACCOUNT_MERGED   // E37-S04: the closed account is told
                    && n.type() != pt.vclubroom.notification.domain.NotificationType.ACCOUNT_DISABLED)                                    // #1070 (LM-5): so is a disabled one, of that
                || contact.email() == null || contact.email().isBlank()) {
                n.emailSkipped();
                continue;
            }
            try {
                emailSender.send(n.type().support()
                    ? new OutgoingEmail(contact.email(), "[Clubroom Support] " + n.title(), supportText(n), supportFrom)
                    : new OutgoingEmail(contact.email(), "[Clubroom] " + subject(n), n.type().admin() ? adminText(n) : text(n)));
                n.emailSent(now);
            } catch (EmailDeliveryException e) {
                log.warn("Email for notification {} failed (attempt {}): {}", n.id(), n.emailAttempts() + 1, e.getMessage());
                n.emailFailed(e.getMessage(), now);
            }
        }
    }

    /** #1363 (AC-15): about Clubroom itself, to its admins, as the Rust mail role writes it. */
    private String adminText(Notification n) {
        StringBuilder text = new StringBuilder();
        if (n.body() != null && !n.body().isBlank()) text.append(n.body()).append("\n\n");
        text.append("Logging in with a password still works for people who set one.\n\n");
        if (n.link() != null) text.append("Check the 42 app: ").append(publicUrl).append(n.link()).append("\n\n");
        return text.append("--\nYou get this because you're a Clubroom admin.\n").toString();
    }

    private String text(Notification n) {
        StringBuilder text = new StringBuilder();
        if (n.body() != null && !n.body().isBlank()) text.append(n.body()).append("\n\n");
        if (n.link() != null) text.append("Open: ").append(publicUrl).append(n.link()).append("\n\n");
        return text.append("--\nChoose which emails you get: ").append(publicUrl).append(AppLinks.notificationSettings()).append("\n").toString();
    }

    /** #1142: the subject is the title, which never ends with a full stop (NT-T8); a stored older one loses it. */
    private static String subject(Notification n) {
        String title = n.title();
        return title.endsWith(".") ? title.substring(0, title.length() - 1) : title;
    }

    private String supportText(Notification n) {
        StringBuilder text = new StringBuilder("Clubroom Support\n================\n\n");
        if (n.body() != null && !n.body().isBlank()) text.append(n.body()).append("\n\n");
        if (n.link() != null) text.append("Your request: ").append(publicUrl).append(n.link()).append("\n\n");
        text.append("--\nReplies to this email aren't read.");                      // #1352 (RC-1): as the Rust mail role
        text.append(n.link() != null ? " Answer on the request page: " + publicUrl + n.link()
            : " To reach us, use Help & feedback in Clubroom.");
        return text.append("\nChoose which emails you get: ").append(publicUrl).append(AppLinks.notificationSettings()).append("\n").toString();
    }
}
