package pt.vclubroom.identity.events;

import java.time.Instant;
import java.util.UUID;

/** E42-S02: an admin removed someone's profile picture after a report; they're told, without the admin's reason. */
public record ProfilePictureRemovedByAdmin(UUID userId, Instant at) {
}
