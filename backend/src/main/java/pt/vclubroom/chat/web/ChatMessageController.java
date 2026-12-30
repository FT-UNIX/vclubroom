package pt.vclubroom.chat.web;

import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.chat.application.ChatMessageView;
import pt.vclubroom.chat.application.ChatPage;
import pt.vclubroom.chat.application.ChatService;
import pt.vclubroom.chat.web.dto.EditMessageRequest;
import pt.vclubroom.chat.web.dto.SendMessageRequest;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Sending is REST, receiving is the push (R-03). A retried POST answers the message it already created. */
@RestController
class ChatMessageController {

    private final ChatService chat;

    ChatMessageController(ChatService chat) {
        this.chat = chat;
    }

    @GetMapping("/api/channels/{channelId}/messages")
    ChatPage history(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("channelId") UUID channelId,
                     @RequestParam(name = "before", required = false) Long before,
                     @RequestParam(name = "era", required = false) Integer era,
                     @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return chat.history(me.actor(), channelId, era, before, Math.clamp(limit, 1, 100));
    }

    @PostMapping("/api/channels/{channelId}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    ChatMessageView send(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("channelId") UUID channelId,
                         @Valid @RequestBody SendMessageRequest request) {
        var command = request.toCommand();
        try {
            return chat.send(me.actor(), channelId, command);
        } catch (org.springframework.dao.DataIntegrityViolationException raced) {
            // #1522 (NIT): two sends of one message at once; the unique nonce kept the first, which both get
            return chat.sent(me.actor(), channelId, command.clientNonce()).orElseThrow(() -> raced);
        }
    }

    /** E40-S01: I'm typing; the client sends this at most every few seconds while I type. */
    @PostMapping("/api/channels/{channelId}/typing")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void typing(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("channelId") UUID channelId) {
        chat.typing(me.actor(), channelId);
    }

    /** #1688: one message as I see it, for a reaction push's refetch. */
    @GetMapping("/api/messages/{messageId}")
    ChatMessageView one(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId) {
        return chat.one(me.actor(), messageId);
    }

    @PatchMapping("/api/messages/{messageId}")
    ChatMessageView edit(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                         @Valid @RequestBody EditMessageRequest request) {
        return chat.edit(me.actor(), messageId, request.body());
    }

    /** E58: my reaction with one emoji (or the club's :name:), added or taken back; the message as I see it. */
    @PutMapping("/api/messages/{messageId}/reactions/{emoji}")
    ChatMessageView reactToChatMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                       @PathVariable("emoji") String emoji) {
        return chat.react(me.actor(), messageId, emoji, true);
    }

    @DeleteMapping("/api/messages/{messageId}/reactions/{emoji}")
    ChatMessageView unreactToChatMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                         @PathVariable("emoji") String emoji) {
        return chat.react(me.actor(), messageId, emoji, false);
    }

    @DeleteMapping("/api/messages/{messageId}")
    ChatMessageView delete(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId) {
        return chat.delete(me.actor(), messageId);
    }
}
