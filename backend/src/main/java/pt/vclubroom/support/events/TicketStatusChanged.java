package pt.vclubroom.support.events;

import java.time.Instant;
import java.util.UUID;

/**
 * The tracker changed what the reporter sees. statusLabel is their wording ("In progress", "Won't do"). question: the
 * team's newest message when it is the newest on the ticket (what "waiting for you" asks), else null (#598 F2).
 */
public record TicketStatusChanged(UUID ticketId, long number, String ref, UUID reporterId, String title, String status,
                                  String statusLabel, boolean closed, Instant occurredAt, String question) {
}
