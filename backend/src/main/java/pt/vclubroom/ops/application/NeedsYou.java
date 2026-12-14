package pt.vclubroom.ops.application;

/**
 * #1251 (AC-14 AR-1, AR-2): what's waiting for an admin, one count per kind, in AR-1's order. The rail, Overview,
 * phones and the bell's admin notices all read these, so they never disagree. A kind with nothing waiting is 0.
 *
 * @param reports      open reports, one per reported thing (MO-13), leaving out MO-9's rows about the viewer
 * @param reviews      reviews of moderation decisions (MO-11): 0 until they exist (#1216)
 * @param clubApprovals clubs waiting for approval
 * @param revivals     revival requests waiting
 * @param noOwner      active clubs with no enabled owner
 * @param offers       "Offer to run" requests for those clubs: 0 until they exist (U-245, U-246)
 * @param lockedOut    open "Can't log in" requests from people who lost access to 42 (UXW-35): shown at once
 * @param helpWaiting  help requests waiting for an answer over a day (U-182 A), never the locked-out ones
 * @param deletionsDue accounts marked for deletion due within 7 days: 0 until the marker exists (AW-9)
 */
public record NeedsYou(long reports, long reviews, long clubApprovals, long revivals, long noOwner, long offers,
                       long lockedOut, long helpWaiting, long deletionsDue) {
}
