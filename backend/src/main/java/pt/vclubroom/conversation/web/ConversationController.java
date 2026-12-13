package pt.vclubroom.conversation.web;

import java.util.List;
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
import pt.vclubroom.conversation.application.ConversationService;
import pt.vclubroom.conversation.application.ConversationView;
import pt.vclubroom.conversation.application.DirectMessageView;
import pt.vclubroom.conversation.application.MessagingSettings;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Direct messages (E27-S01), and groups (E27-S03). From the app only (ApiScopes): private conversations never go through tokens. */
@RestController
class ConversationController {

    record StartConversationRequest(List<UUID> userIds, String title) { }

    record AddPersonRequest(UUID userId) { }

    record RenameRequest(String title) { }

    record PictureRequest(UUID mediaId) { }

    record DescriptionRequest(String description) { }

    /** clientNonce (E58, optional): the app's id for a new message, the same on every retry of it. Edits ignore it. */
    record DirectMessageRequest(String body, Long replyToId, List<UUID> mediaIds, UUID clientNonce) { }

    record ReadUpTo(Long lastSeenMessageId) { }

    /**
     * reason (#1351, PV-5), when not allowed: FRIENDS_ONLY when they only take messages from friends, NO_SHARED_CLUB when
     * they also take them from people in their clubs but we share none (never which clubs); null across a block.
     */
    record MayMessage(boolean allowed,
                      @io.swagger.v3.oas.annotations.media.Schema(types = {"string", "null"}, allowableValues = {"FRIENDS_ONLY", "NO_SHARED_CLUB"})
                      String reason) { }

    private final ConversationService conversations;

    ConversationController(ConversationService conversations) {
        this.conversations = conversations;
    }

    @PostMapping("/api/conversations")
    ConversationView startConversation(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody StartConversationRequest request) {
        return conversations.start(me.userId(), request == null ? null : request.userIds(), request == null ? null : request.title());
    }

    @GetMapping("/api/conversations")
    List<ConversationView> listConversations(@AuthenticationPrincipal AuthenticatedUser me) {
        return conversations.mine(me.userId());
    }

    @GetMapping("/api/conversations/{conversationId}")
    ConversationView getConversation(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId) {
        return conversations.one(me.userId(), conversationId);
    }

    @PatchMapping("/api/conversations/{conversationId}")
    ConversationView renameConversation(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId,
                                        @RequestBody RenameRequest request) {
        return conversations.rename(me.userId(), conversationId, request == null ? null : request.title());
    }

    /** E38-S04: a group's picture (mediaId null removes it). */
    @PutMapping("/api/conversations/{conversationId}/picture")
    ConversationView changePicture(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId,
                                   @RequestBody PictureRequest request) {
        return conversations.changePicture(me.userId(), conversationId, request == null ? null : request.mediaId());
    }

    /** E38-S04: a group's short description (blank clears it). */
    @PutMapping("/api/conversations/{conversationId}/description")
    ConversationView describe(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId,
                              @RequestBody DescriptionRequest request) {
        return conversations.describe(me.userId(), conversationId, request == null ? null : request.description());
    }

    @PostMapping("/api/conversations/{conversationId}/participants")
    ConversationView addConversationParticipant(@AuthenticationPrincipal AuthenticatedUser me,
                                                @PathVariable("conversationId") UUID conversationId, @RequestBody AddPersonRequest request) {
        return conversations.addPerson(me.userId(), conversationId, request == null ? null : request.userId());
    }

    /** #1203 (PF-2): groups I've been asked back into. */
    @GetMapping("/api/conversations/invites")
    java.util.List<pt.vclubroom.conversation.application.GroupInviteView> groupInvites(@AuthenticationPrincipal AuthenticatedUser me) {
        return conversations.invites(me.userId());
    }

    @PostMapping("/api/conversations/invites/{inviteId}/join")
    ConversationView joinGroupInvite(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("inviteId") UUID inviteId) {
        return conversations.acceptInvite(me.userId(), inviteId);
    }

    @PostMapping("/api/conversations/invites/{inviteId}/decline")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void declineGroupInvite(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("inviteId") UUID inviteId) {
        conversations.declineInvite(me.userId(), inviteId);
    }

    /** Removing myself is leaving. */
    @DeleteMapping("/api/conversations/{conversationId}/participants/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeConversationParticipant(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId,
                                       @PathVariable("userId") UUID userId) {
        conversations.removePerson(me.userId(), conversationId, userId);
    }

    @GetMapping("/api/conversations/{conversationId}/messages")
    List<DirectMessageView> listDirectMessages(@AuthenticationPrincipal AuthenticatedUser me,
                                               @PathVariable("conversationId") UUID conversationId,
                                               @RequestParam(name = "before", required = false) Long before) {
        return conversations.messages(me.userId(), conversationId, before);
    }

    /** E40-S01: I'm typing; the client sends this at most every few seconds while I type. */
    @PostMapping("/api/conversations/{conversationId}/typing")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void typing(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId) {
        conversations.typing(me.userId(), conversationId);
    }

    @PostMapping("/api/conversations/{conversationId}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    DirectMessageView sendDirectMessage(@AuthenticationPrincipal AuthenticatedUser me,
                                        @PathVariable("conversationId") UUID conversationId, @RequestBody DirectMessageRequest request) {
        return conversations.send(me.userId(), conversationId, request == null ? null : request.body(),
            request == null ? null : request.replyToId(), request == null ? null : request.mediaIds(),
            request == null ? null : request.clientNonce());
    }

    @PatchMapping("/api/conversation-messages/{messageId}")
    DirectMessageView editDirectMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                                        @RequestBody DirectMessageRequest request) {
        return conversations.edit(me.userId(), messageId, request == null ? null : request.body());
    }

    /** E38-S01: my reaction with one emoji (any), added or taken back. */
    @PutMapping("/api/conversation-messages/{messageId}/reactions/{emoji}")
    DirectMessageView react(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                            @PathVariable("emoji") String emoji) {
        return conversations.react(me.userId(), messageId, emoji, true);
    }

    @DeleteMapping("/api/conversation-messages/{messageId}/reactions/{emoji}")
    DirectMessageView unreact(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                              @PathVariable("emoji") String emoji) {
        return conversations.react(me.userId(), messageId, emoji, false);
    }

    @DeleteMapping("/api/conversation-messages/{messageId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void deleteDirectMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId) {
        conversations.delete(me.userId(), messageId);
    }

    @PutMapping("/api/conversations/{conversationId}/read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void markConversationRead(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("conversationId") UUID conversationId,
                              @RequestBody ReadUpTo request) {
        conversations.markRead(me.userId(), conversationId, request == null ? null : request.lastSeenMessageId());
    }

    @GetMapping("/api/me/messaging")
    MessagingSettings getMessagingSettings(@AuthenticationPrincipal AuthenticatedUser me) {
        return conversations.settings(me.userId());
    }

    @PutMapping("/api/me/messaging")
    MessagingSettings changeMessagingSettings(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody MessagingSettings request) {
        return conversations.changeSettings(me.userId(), request != null && request.fromClubMembers());
    }

    /** For a profile's Message button: whether I may message them. */
    @GetMapping("/api/users/{userId}/can-message")
    MayMessage canMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        boolean allowed = conversations.mayMessage(me.userId(), userId);
        return new MayMessage(allowed, allowed ? null : conversations.whyNot(me.userId(), userId));
    }
}
