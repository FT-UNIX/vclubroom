package pt.vclubroom.community.web;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.community.application.RoomMessageView;
import pt.vclubroom.community.application.RoomPage;
import pt.vclubroom.community.application.RoomService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** /api/community/topics/{slug}/messages (E32-S02): a topic's live room. From the app only, like the tab. */
@RestController
class RoomController {

    /** clientNonce (E58, optional): the app's id for a new message, the same on every retry of it. */
    /**
     * clientNonce (E58, optional): the app's id for a new message, the same on every retry of it. replyToId: a message of
     * the room. mediaIds: up to 10 files uploaded for chat.
     */
    record NewRoomMessage(String body, java.util.UUID clientNonce, Long replyToId, java.util.List<java.util.UUID> mediaIds) { }

    record EditRoomMessage(String body) { }

    private final RoomService rooms;

    RoomController(RoomService rooms) {
        this.rooms = rooms;
    }

    @GetMapping("/api/community/topics/{slug}/messages")
    RoomPage roomMessages(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("slug") String slug,
                          @RequestParam(name = "before", required = false) Long before) {
        return rooms.history(me.userId(), slug, before);
    }

    @PostMapping("/api/community/topics/{slug}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    RoomMessageView sendRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("slug") String slug,
                                    @RequestBody NewRoomMessage request) {
        return rooms.send(me.userId(), slug, request.body(), request.clientNonce(), request.replyToId(),
            request.mediaIds());
    }

    /** E58: authors edit their own messages. */
    @PatchMapping("/api/community/messages/{messageId}")
    RoomMessageView editRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                    @RequestBody EditRoomMessage request) {
        return rooms.edit(me.userId(), messageId, request == null ? null : request.body());
    }

    /** E58: my reaction with one emoji (or the Community's :name:), added or taken back; the message with my reactions. */
    @PutMapping("/api/community/messages/{messageId}/reactions/{emoji}")
    RoomMessageView reactToRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                       @PathVariable("emoji") String emoji) {
        return rooms.react(me.userId(), messageId, emoji, true);
    }

    @DeleteMapping("/api/community/messages/{messageId}/reactions/{emoji}")
    RoomMessageView unreactToRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                         @PathVariable("emoji") String emoji) {
        return rooms.react(me.userId(), messageId, emoji, false);
    }

    @DeleteMapping("/api/community/messages/{messageId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void deleteRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId) {
        rooms.delete(me.userId(), messageId);
    }
}
