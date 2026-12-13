package pt.vclubroom.club.application;

import java.util.List;
import pt.vclubroom.identity.api.UserSummary;

/**
 * What archiving a club would do (#1393, #1206), for the confirm's live counts: the members told (not the one asking),
 * the upcoming events cancelled and the people going to them, the invite links that stop working, the join requests
 * closed, and the owners told (the asking owner's co-owners; every owner for an admin).
 */
public record ArchivePreview(long members, long upcomingEvents, long goingToUpcoming, long inviteLinks,
                             long waitingRequests, List<UserSummary> coOwners) {
}
