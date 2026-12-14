package pt.vclubroom.social.web;

import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.social.application.FriendRequestsView;
import pt.vclubroom.social.application.FriendService;
import pt.vclubroom.social.application.FriendView;
import pt.vclubroom.social.application.FriendshipView;

/** Friends (E26-S01). From the app only, like blocks (ApiScopes). */
@RestController
class FriendController {

    record FriendRequestBody(UUID userId) { }

    private final FriendService friends;

    private final pt.vclubroom.identity.api.Blocks blocks;

    FriendController(FriendService friends, pt.vclubroom.identity.api.Blocks blocks) {
        this.blocks = blocks;
        this.friends = friends;
    }

    @PostMapping("/api/me/friend-requests")
    FriendshipView sendFriendRequest(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody FriendRequestBody body) {
        if (body == null || body.userId() == null) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("USER_REQUIRED", "Choose someone to send a friend request to.");
        }
        return friends.send(me.userId(), body.userId());
    }

    @GetMapping("/api/me/friend-requests")
    FriendRequestsView listFriendRequests(@AuthenticationPrincipal AuthenticatedUser me) {
        return friends.requests(me.userId());
    }

    @PostMapping("/api/me/friend-requests/{requestId}/accept")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void acceptFriendRequest(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("requestId") UUID requestId) {
        friends.accept(me.userId(), requestId);
    }

    @PostMapping("/api/me/friend-requests/{requestId}/decline")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void declineFriendRequest(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("requestId") UUID requestId) {
        friends.decline(me.userId(), requestId);
    }

    @DeleteMapping("/api/me/friend-requests/{requestId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancelFriendRequest(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("requestId") UUID requestId) {
        friends.cancel(me.userId(), requestId);
    }

    @GetMapping("/api/me/friends")
    List<FriendView> listFriends(@AuthenticationPrincipal AuthenticatedUser me) {
        return friends.friends(me.userId());
    }

    @DeleteMapping("/api/me/friends/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void unfriend(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        friends.unfriend(me.userId(), userId);
    }

    @GetMapping("/api/users/{userId}/friendship")
    FriendshipView friendshipWith(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        // #1630: across a block, either way, there's no friendship to show
        return blocks.eitherBlocked(me.userId(), userId) ? new FriendshipView("NONE", null) : friends.friendship(me.userId(), userId);
    }
}
