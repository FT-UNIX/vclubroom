package pt.vclubroom.social.application;

/**
 * Someone's follower and following counts, and whether I follow them (E32-S07). listsVisible (E42-S08): whether I may see
 * their lists; when not, the counts are null too, so popularity doesn't leak.
 */
public record FollowStats(Long followers, Long following, boolean followedByMe, boolean listsVisible) {
}
