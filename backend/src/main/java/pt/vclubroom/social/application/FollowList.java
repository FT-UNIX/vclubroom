package pt.vclubroom.social.application;

import java.time.Instant;
import java.util.List;
import pt.vclubroom.identity.api.UserSummary;

/**
 * A page of someone's followers or following (E42-S07), newest follow first. followsMe: they follow the viewer ("Follows
 * you"); followedByMe: the viewer follows them (the button). total: the list's size for this viewer, for showing search.
 */
public record FollowList(List<Entry> items, String nextBefore, int total) {

    public record Entry(UserSummary person, Instant since, boolean followsMe, boolean followedByMe) { }
}
