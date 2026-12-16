package pt.vclubroom.community.web;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.community.application.ModerationService;
import pt.vclubroom.community.application.ModerationService.ModeratorView;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Community moderation (E32-S03): removing content (moderators), appointing moderators (admins, under /api/admin). */
@RestController
class ModerationController {

    private final ModerationService moderation;

    private final pt.vclubroom.audit.api.AuditTrail audit;

    ModerationController(ModerationService moderation, pt.vclubroom.audit.api.AuditTrail audit) {
        this.moderation = moderation;
        this.audit = audit;
    }

    /** Whether I moderate the community, so the app shows Remove buttons and the reports queue. */
    @GetMapping("/api/community/moderation")
    Map<String, Boolean> myCommunityModeration(@AuthenticationPrincipal AuthenticatedUser me) {
        return Map.of("moderator", moderation.isModerator(me.userId(), me.actor().admin()));
    }

    @PostMapping("/api/community/posts/{postId}/remove")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeCommunityPost(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("postId") UUID postId) {
        moderation.removePost(me.actor(), postId);
    }

    @PostMapping("/api/community/messages/{messageId}/remove")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void removeRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                           @org.springframework.web.bind.annotation.RequestBody(required = false) RemovalRequest request) {
        RemovalRequest why = request == null ? new RemovalRequest(null, null) : request;
        moderation.removeRoomMessage(me.actor(), messageId, why.reason(), why.note()).ifPresent(author -> {    // #1531: after the reports' decisions commit
            throw new pt.vclubroom.shared.error.ConflictException("ALREADY_DELETED",
                author + " already deleted this, so there's nothing to remove.");
        });
    }

    /** #1080 (MO-3a): why, both optional: the reason (up to 120) and a note to the author (up to 300). */
    record RemovalRequest(String reason, String note) { }

    /** #1080 (MO-14): the reason an admin's restore needs (an Undo needs none). */
    record RestoreRequest(String reason) { }

    /** #1080 (MO-14): the remover's 10 s Undo, or an admin's restore with a reason. */
    @PostMapping("/api/community/messages/{messageId}/restore")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void restoreRoomMessage(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("messageId") long messageId,
                            @org.springframework.web.bind.annotation.RequestBody(required = false) RestoreRequest request) {
        moderation.restoreRoomMessage(me.actor(), messageId, request == null ? null : request.reason());
    }

    @GetMapping("/api/admin/community/moderators")
    List<ModeratorView> communityModerators() {
        return moderation.moderators();
    }

    @PutMapping("/api/admin/community/moderators/{login}")
    @org.springframework.transaction.annotation.Transactional
    ModeratorView appointCommunityModerator(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("login") String login) {
        ModeratorView appointed = moderation.appoint(me.actor(), login);
        audit.record(me.userId(), "COMMUNITY_MODERATOR_APPOINTED", "USER", appointed.person().id(), appointed.person().login());   // E35
        return appointed;
    }

    @DeleteMapping("/api/admin/community/moderators/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @org.springframework.transaction.annotation.Transactional
    void dismissCommunityModerator(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        moderation.dismiss(userId);
        audit.record(me.userId(), "COMMUNITY_MODERATOR_DISMISSED", "USER", userId, null);
    }
}
