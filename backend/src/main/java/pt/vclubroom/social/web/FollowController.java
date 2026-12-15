package pt.vclubroom.social.web;

import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.social.application.FollowService;
import pt.vclubroom.social.application.FollowStats;

/** /api/users/{userId}/follow (E32-S07). From the app only, like friends (ApiScopes). */
@RestController
class FollowController {

    private final FollowService follows;

    private final pt.vclubroom.identity.api.ProfileAccess profiles;

    FollowController(FollowService follows, pt.vclubroom.identity.api.ProfileAccess profiles) {
        this.profiles = profiles;
        this.follows = follows;
    }

    @GetMapping("/api/users/{userId}/follow")
    FollowStats followStats(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        profiles.require(me.userId(), userId);                              // #1630 (PF-1)
        return follows.stats(me.userId(), userId);
    }

    @PutMapping("/api/users/{userId}/follow")
    FollowStats follow(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        return follows.follow(me.userId(), userId);
    }

    @DeleteMapping("/api/users/{userId}/follow")
    FollowStats unfollow(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        return follows.unfollow(me.userId(), userId);
    }
}
