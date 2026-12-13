package pt.vclubroom.membership.application;

import java.util.List;
import pt.vclubroom.identity.api.UserSummary;

/**
 * What anyone may know about a club's people: how many members, and who the owners are. ownerSince (#1367, R2C-38):
 * when each owner last became one, from the club's timeline; since is null for owners from before the timeline.
 */
public record MemberSummary(long memberCount, List<UserSummary> owners, List<OwnerSince> ownerSince) {

    public record OwnerSince(java.util.UUID userId,
                             @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, format = "date-time")
                             java.time.Instant since) {
    }
}
