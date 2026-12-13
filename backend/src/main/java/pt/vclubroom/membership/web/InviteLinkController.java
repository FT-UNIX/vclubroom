package pt.vclubroom.membership.web;

import java.time.Duration;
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
import pt.vclubroom.membership.application.CreatedInviteLink;
import pt.vclubroom.membership.application.InviteLinkPreview;
import pt.vclubroom.membership.application.InviteLinkService;
import pt.vclubroom.membership.application.InviteLinkView;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Invite links (E07-S05): managed by members who may approve members; opened by anyone signed in who has one. */
@RestController
class InviteLinkController {

    /** expiresInHours: 1, 24, 168 (7 days) or 720 (30 days). maxUses: null for no limit, else 1 to 1000. */
    record CreateInviteLinkRequest(int expiresInHours, Integer maxUses) { }

    /** landingPath (#1128): where to go after joining; the club's page for now (the Lounge needs the space module). */
    record JoinedThroughLink(UUID membershipId, String landingPath) { }

    private final InviteLinkService links;

    InviteLinkController(InviteLinkService links) {
        this.links = links;
    }

    @GetMapping("/api/clubs/{clubId}/invite-links")
    List<InviteLinkView> listInviteLinks(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId) {
        return links.list(me.actor(), clubId);
    }

    /** The answer holds the link's path: the only time it is shown. */
    @PostMapping("/api/clubs/{clubId}/invite-links")
    @ResponseStatus(HttpStatus.CREATED)
    CreatedInviteLink createInviteLink(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                                     @RequestBody CreateInviteLinkRequest request) {
        return links.create(me.actor(), clubId, Duration.ofHours(request.expiresInHours()), request.maxUses());
    }

    @DeleteMapping("/api/clubs/{clubId}/invite-links/{linkId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void revokeInviteLink(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                          @PathVariable("linkId") UUID linkId) {
        links.revoke(me.actor(), clubId, linkId);
    }

    @GetMapping("/api/invite-links/{token}")
    InviteLinkPreview previewInviteLink(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("token") String token) {
        return links.preview(me.actor(), token);
    }

    @PostMapping("/api/invite-links/{token}/join")
    JoinedThroughLink joinThroughInviteLink(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("token") String token) {
        return new JoinedThroughLink(links.join(me.actor(), token), links.landingPath(token));
    }

    /** #1128: the logged-out invite page. */
    @GetMapping("/api/public/invites/{token}")
    pt.vclubroom.membership.application.PublicInvite publicInvite(@PathVariable("token") String token) {
        return links.publicPreview(token);
    }
}
