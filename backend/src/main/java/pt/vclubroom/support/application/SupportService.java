package pt.vclubroom.support.application;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.support.domain.Ticket;
import pt.vclubroom.support.domain.TicketMessage;
import pt.vclubroom.support.domain.TicketType;
import pt.vclubroom.support.events.TicketSubmitted;
import pt.vclubroom.support.persistence.TicketLinks;
import pt.vclubroom.support.persistence.TicketMessageRepository;
import pt.vclubroom.support.persistence.TicketRepository;

/**
 * Sending, reading and answering your own tickets. Saving is all these do: TrackerSyncJob passes tickets and replies on
 * to the tracker, so they work even while it is down. Nobody else's tickets are visible here; the team uses the tracker.
 */
@Service
public class SupportService {

    /** The browser only matters for these; the others don't store it (data minimisation). */
    private static final Set<TicketType> WITH_BROWSER = Set.of(TicketType.BUG, TicketType.ACCESSIBILITY);

    private final TicketRepository tickets;
    private final TicketMessageRepository messages;
    private final TicketLinks links;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final int dailyLimit;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    SupportService(TicketRepository tickets, TicketMessageRepository messages, TicketLinks links, ApplicationEventPublisher events,
                   Clock clock, @Value("${app.support.daily-limit:10}") int dailyLimit, org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.tickets = tickets;
        this.messages = messages;
        this.links = links;
        this.events = events;
        this.clock = clock;
        this.dailyLimit = dailyLimit;
    }

    @Transactional
    public TicketView submit(Actor actor, NewTicket command) {
        Instant now = clock.instant();
        if (tickets.countByReporterIdAndCreatedAtAfter(actor.userId(), now.minus(Duration.ofDays(1))) >= dailyLimit) {
            throw new BusinessRuleException("TICKET_LIMIT_REACHED",     // #598 F2: the limit as its own member, no "Please"
                "You have sent " + dailyLimit + " tickets in the last 24 hours. Try again tomorrow.",
                java.util.Map.of("limit", Integer.toString(dailyLimit)));
        }
        Ticket ticket = tickets.save(Ticket.open(tickets.nextNumber(), actor.userId(), command.type(), command.title().strip(),
            command.description().strip(), appPath(command.pageUrl()),
            WITH_BROWSER.contains(command.type()) ? trim(command.userAgent(), 300) : null, now));
        events.publishEvent(new TicketSubmitted(ticket.id(), ticket.number(), ticket.ref(), ticket.reporterId(), ticket.title(), now));
        return TicketView.of(ticket);
    }

    /** E37-S06: what the "I can't log in" form sends. what: LOST_42, NO_PASSWORD, FORGOT_PASSWORD or OTHER. */
    public record CantLogIn(String fortyTwoLogin, String displayName, String email, String what, String proof) { }

    /** #1546: "I can't log in" requests a day from one address for one email that open a ticket. */
    static final int CANT_LOG_IN_PER_ADDRESS = 3;
    /** #1546 review: past those, this many more from that address join the open ticket; the rest are dropped unsaid. */
    static final int CANT_LOG_IN_APPENDS = 5;
    /** #1546 review: distinct addresses a day for one email; a new one past it is refused. One address can't reach it. */
    static final int CANT_LOG_IN_ADDRESSES = 10;

    /**
     * E37-S06: an "I can't log in" request, without an account. #1546: counted per (email, address), so a stranger
     * typing someone's email can't use up theirs: past three a day from one address, the next five are added to that
     * email's open ticket (staff see both) and the rest are dropped, all answered as any other; a new address once ten
     * have asked for the email that day is refused in words that say nothing about other requests, so it takes ten
     * addresses, not one, to stop the owner asking. {@code from}: the address's keyed hash. Returns the ticket's
     * reference, for the caller's logs only (null when dropped): the public form never shows it.
     */
    @Transactional
    public String submitCantLogIn(CantLogIn form, String from) {
        String email = form.email() == null ? "" : form.email().strip();
        if (email.isEmpty() || !email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+") || email.length() > 320) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("EMAIL_MISSING", "Add an email so we can answer you.");
        }
        String lower = email.toLowerCase(java.util.Locale.ROOT);
        Instant now = clock.instant();
        // two at once for one email are counted one after the other (#1535's race)
        jdbc.queryForObject("select 1 from (select pg_advisory_xact_lock(hashtextextended(?, 1546))) l", Integer.class, lower);
        java.sql.Timestamp dayAgo = java.sql.Timestamp.from(now.minus(Duration.ofDays(1)));
        int fromHere = jdbc.queryForObject("""
            select count(*) from support.cant_log_in_requests where email = ? and requested_from is not distinct from ? and created_at > ?""",
            Integer.class, lower, from, dayAgo);
        int addresses = jdbc.queryForObject("""
            select count(distinct coalesce(requested_from, '')) from support.cant_log_in_requests where email = ? and created_at > ?""",
            Integer.class, lower, dayAgo);
        if (fromHere == 0 && addresses >= CANT_LOG_IN_ADDRESSES) {
            throw new BusinessRuleException("CANT_LOG_IN_LIMIT", "We can't take another request for this email address today. "
                + "If it's urgent, email support@clubroom.ft-unix.club from that address.");
        }
        if (fromHere >= CANT_LOG_IN_PER_ADDRESS + CANT_LOG_IN_APPENDS) {
            return null;                                                         // the same {} answer; nothing kept
        }
        String reason = switch (form.what() == null ? "" : form.what()) {
            case "LOST_42", "NO_PASSWORD", "FORGOT_PASSWORD" -> form.what();
            default -> "OTHER";
        };
        String what = switch (reason) {
            case "LOST_42" -> "I lost access to my 42 account";
            case "NO_PASSWORD" -> "I never set a password and 42 login doesn't work";
            case "FORGOT_PASSWORD" -> "I forgot my password";
            default -> "Something else";
        };
        String description = "What happened: " + what
            + "\n42 login: " + trim(blankToDash(form.fortyTwoLogin()), 64)
            + "\nClubroom display name: " + trim(blankToDash(form.displayName()), 100)
            + "\nTo check it's them: " + trim(blankToDash(form.proof()), 2000);
        java.util.Optional<Ticket> open = fromHere < CANT_LOG_IN_PER_ADDRESS ? java.util.Optional.empty()
            : tickets.findFirstByContactEmailIgnoreCaseOrderByCreatedAtDesc(email).filter(t -> !t.status().closed());
        Ticket ticket;
        if (open.isPresent()) {
            ticket = open.get();
            messages.save(TicketMessage.fromReporter(ticket.id(), "Another Can't log in request for this email:\n" + description, now));
            ticket.reporterReplied(now);
        } else {
            ticket = tickets.save(Ticket.openCantLogIn(tickets.nextNumber(), "Can't log in", description, email, reason, now));
        }
        jdbc.update("insert into support.cant_log_in_requests (id, email, requested_from, ticket_id, created_at) values (?, ?, ?, ?, ?)",
            UUID.randomUUID(), lower, from, ticket.id(), java.sql.Timestamp.from(now));
        return ticket.ref();
    }

    private static String blankToDash(String s) {
        return s == null || s.isBlank() ? "-" : s.strip();
    }

    @Transactional(readOnly = true)
    public List<TicketView> mine(Actor actor) {
        return tickets.findByReporterIdOrderByCreatedAtDesc(actor.userId()).stream().map(TicketView::of).toList();
    }

    @Transactional(readOnly = true)
    public TicketDetails get(Actor actor, long number) {
        Ticket ticket = mine(actor, number);
        return TicketDetails.of(ticket, messages.findByTicketIdOrderByCreatedAt(ticket.id()).stream().map(MessageView::of).toList(),
            links.of(ticket.id()).stream().map(LinkedWorkView::of).toList());
    }

    /** A reply on my ticket, while it is open (E17-S03). */
    @Transactional
    public MessageView reply(Actor actor, long number, String body) {
        Ticket ticket = mine(actor, number);
        if (ticket.status().closed()) {
            throw new BusinessRuleException("TICKET_CLOSED", "This request is closed. If you still need help, send a new one.");
        }
        Instant now = clock.instant();
        ticket.reporterReplied(now);
        return MessageView.of(messages.save(TicketMessage.fromReporter(ticket.id(), body.strip(), now)));
    }

    private Ticket mine(Actor actor, long number) {
        return tickets.findByNumberAndReporterId(number, actor.userId())
            .orElseThrow(() -> new NotFoundException("TICKET_NOT_FOUND", "This request isn't available."));
    }

    /** Only a page of this app ("/c/chess?tab=x"): anything else is dropped rather than passed on to the team. */
    private static String appPath(String pageUrl) {
        if (pageUrl == null || !pageUrl.startsWith("/") || pageUrl.startsWith("//")) {
            return null;
        }
        return trim(IssueText.pageForReport(pageUrl), 500);   // #1486 (SI-3): never a token, whatever the client sent
    }

    private static String trim(String value, int max) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String v = value.strip();
        return v.length() <= max ? v : v.substring(0, max);
    }
}
