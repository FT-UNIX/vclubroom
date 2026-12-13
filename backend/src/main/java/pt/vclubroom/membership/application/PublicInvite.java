package pt.vclubroom.membership.application;

/**
 * #1128: the logged-out /invite/{token} page, by the link card's rules: ACTIVE, PENDING or ARCHIVED with the club;
 * UNAVAILABLE (a dead or unknown link, a rejected club) with nothing. Never the inviter.
 */
public record PublicInvite(String state, Club club) {

    /** memberCount: only from 10 members (DV2-10), else null. */
    public record Club(String name, String slug, String pictureUrl, String tagline, Long memberCount) {
    }

    static final PublicInvite UNAVAILABLE = new PublicInvite("UNAVAILABLE", null);
}
