package pt.vclubroom.identity.web.dto;

import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.UserStatus;

/** Any of them; what is left out stays as it is. expectedFortyTwoLogin: "" clears it (E37-S02).
 *  reason (U-21): required to disable someone or remove an admin. labelOverride: "" goes back to automatic (U-16). */
public record UpdateUserRequest(PlatformRole platformRole, UserStatus status, String expectedFortyTwoLogin, String reason, String labelOverride,
                                String fortyTwoLoginVisibility, String removePosts) {

    /** #1215 (MO-4): with a disable, "Also remove their posts": DAY, WEEK or ALL; none keeps them. */
    public UpdateUserRequest(PlatformRole platformRole, UserStatus status, String expectedFortyTwoLogin, String reason,
                             String labelOverride, String fortyTwoLoginVisibility) {
        this(platformRole, status, expectedFortyTwoLogin, reason, labelOverride, fortyTwoLoginVisibility, null);
    }
}
