package pt.vclubroom.club.application;

import static io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED;

import io.swagger.v3.oas.annotations.media.Schema;
import java.util.List;
import pt.vclubroom.identity.api.UserSummary;

/**
 * What archiving a club would do (#1393, #1206), for the confirm's live counts: the members told (not the one asking),
 * the upcoming events cancelled and the people going to them, the running goals that end, the join requests and
 * ownership invitations closed, the invite links that stop working, and the owners told (the asking owner's co-owners;
 * every owner for an admin). The names are the admin console's (CM2-7).
 */
public record ArchivePreview(@Schema(requiredMode = REQUIRED) long members, @Schema(requiredMode = REQUIRED) long futureEvents,
                             @Schema(requiredMode = REQUIRED) long peopleGoing, @Schema(requiredMode = REQUIRED) long runningGoals,
                             @Schema(requiredMode = REQUIRED) long pendingRequests,
                             @Schema(requiredMode = REQUIRED) long pendingInvitations,
                             @Schema(requiredMode = REQUIRED) long activeInviteLinks,
                             @Schema(requiredMode = REQUIRED) List<UserSummary> coOwners) {
}
