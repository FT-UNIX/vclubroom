package pt.vclubroom.membership.web.dto;

import java.util.List;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.application.MemberSummary;

/** ownerSince (#1367, R2C-38): when each owner last became one; since is null for owners from before the timeline. */
public record MemberSummaryResponse(long memberCount, List<UserSummary> owners, List<MemberSummary.OwnerSince> ownerSince) {

    public static MemberSummaryResponse from(MemberSummary s) {
        return new MemberSummaryResponse(s.memberCount(), s.owners(), s.ownerSince());
    }
}
