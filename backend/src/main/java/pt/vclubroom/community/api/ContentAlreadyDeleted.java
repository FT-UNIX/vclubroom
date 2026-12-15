package pt.vclubroom.community.api;

import java.util.UUID;

/**
 * #1531: a moderator went to remove Community content its author had already deleted. Nothing is removed and nobody
 * is told it was; the report module decides the open reports about it (ACTIONED, by this moderator), so the queue
 * empties and the reporters hear back.
 */
public record ContentAlreadyDeleted(String targetType, String targetId, UUID moderatorId) {
}
