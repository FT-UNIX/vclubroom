package pt.vclubroom.social.web;

import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.social.application.FollowList;
import pt.vclubroom.social.application.FollowService;

/** Followers and following lists (E42-S07) and who may see them (E42-S08). From the app only (ApiScopes). */
@RestController
class FollowListController {

    record VisibilityRequest(String visibility) { }

    record Visibility(String visibility) { }

    private final FollowService follows;

    private final pt.vclubroom.identity.api.ProfileAccess profiles;

    FollowListController(FollowService follows, pt.vclubroom.identity.api.ProfileAccess profiles) {
        this.profiles = profiles;
        this.follows = follows;
    }

    @GetMapping("/api/users/{userId}/followers")
    FollowList followers(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                         @RequestParam(name = "before", required = false) String before, @RequestParam(name = "q", required = false) String q) {
        profiles.require(me.userId(), userId);                              // #1630 (PF-1)
        return follows.list(me.userId(), userId, true, before, q);
    }

    @GetMapping("/api/users/{userId}/following")
    FollowList following(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                         @RequestParam(name = "before", required = false) String before, @RequestParam(name = "q", required = false) String q) {
        profiles.require(me.userId(), userId);                              // #1630 (PF-1)
        return follows.list(me.userId(), userId, false, before, q);
    }

    /** "Remove follower": no block, no notification. */
    @DeleteMapping("/api/me/followers/{userId}")
    ResponseEntity<Void> removeFollower(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        follows.removeFollower(me.userId(), userId);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/api/me/follow-privacy")
    Visibility visibility(@AuthenticationPrincipal AuthenticatedUser me) {
        return new Visibility(follows.listVisibility(me.userId()));
    }

    @PutMapping("/api/me/follow-privacy")
    Visibility chooseVisibility(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody VisibilityRequest request) {
        return new Visibility(follows.chooseListVisibility(me.userId(), request == null ? null : request.visibility()));
    }
}
