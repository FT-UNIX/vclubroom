package pt.vclubroom.membership.web;

import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.membership.application.MemberQueryService;
import pt.vclubroom.membership.application.MemberService;
import pt.vclubroom.membership.web.dto.MemberResponse;
import pt.vclubroom.membership.web.dto.MemberSummaryResponse;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.shared.web.PageResponse;

/** /api/** requires a logged-in user (SecurityConfig). */
@RestController
class MemberController {

    private final MemberQueryService queries;
    private final MemberService members;

    MemberController(MemberQueryService queries, MemberService members) {
        this.queries = queries;
        this.members = members;
    }

    /** Member count and owners for the club page; any logged-in user may see them. */
    @GetMapping("/api/clubs/{clubId}/member-summary")
    MemberSummaryResponse summary(@PathVariable("clubId") UUID clubId) {
        return MemberSummaryResponse.from(queries.summary(clubId));
    }

    /** "/members/me" (leave) is a literal path segment, so Spring prefers it to "{userId}" for DELETE. */
    @GetMapping("/api/clubs/{clubId}/members")
    PageResponse<MemberResponse> list(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                                      @RequestParam(name = "query", required = false) String query,
                                      @RequestParam(name = "roleId", required = false) UUID roleId,
                                      @RequestParam(name = "page", defaultValue = "0") int page,
                                      @RequestParam(name = "size", defaultValue = "50") int size,
                                      @RequestParam(name = "excludeBlocked", defaultValue = "false") boolean excludeBlocked) {
        var result = queries.members(clubId, me.actor(), query, roleId, Math.max(page, 0), Math.clamp(size, 1, 100), excludeBlocked);
        return new PageResponse<>(result.items().stream().map(MemberResponse::from).toList(),
            result.page(), result.size(), result.totalElements());
    }

    /**
     * #1185, #1142, #1519 (CM2-10, CF-2): what the moderator gave. moderation: for moderation or not (not said:
     * moderation; a block always is); reason: why, up to 200 characters, required for moderation; note: free text to
     * the person. Reason and note: "Rule 1: Be respectful", or their own.
     */
    record Removal(Boolean moderation, String reason, String note) { }

    @DeleteMapping("/api/clubs/{clubId}/members/{userId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void remove(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                @PathVariable("userId") UUID userId,
                @org.springframework.web.bind.annotation.RequestBody(required = false) Removal removal) {
        members.remove(me.actor(), clubId, userId, removal == null ? null : removal.moderation(),   // #1519 (CM2-10, CF-2)
            removal == null ? null : removal.reason(), removal == null ? null : removal.note());
    }

    /** #1142: Remove and block (MEMBER_REMOVE): removed if a member, and kept from joining, asking or invite links. */
    @org.springframework.web.bind.annotation.PostMapping("/api/clubs/{clubId}/members/{userId}/block")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void block(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
               @PathVariable("userId") UUID userId,
               @org.springframework.web.bind.annotation.RequestBody(required = false) Removal removal) {
        members.removeAndBlock(me.actor(), clubId, userId, removal == null ? null : removal.reason(),
            removal == null ? null : removal.note());
    }

    /** #1142: unblock; 404 NOT_BLOCKED. */
    @DeleteMapping("/api/clubs/{clubId}/members/{userId}/block")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void unblock(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId,
                 @PathVariable("userId") UUID userId) {
        members.unblock(me.actor(), clubId, userId);
    }

    /** #1142: Blocked from {club}, newest first (MEMBER_REMOVE). */
    @GetMapping("/api/clubs/{clubId}/blocked-members")
    java.util.List<pt.vclubroom.membership.application.BlockedMember> blocked(
            @AuthenticationPrincipal AuthenticatedUser me, @PathVariable("clubId") UUID clubId) {
        return queries.blocked(clubId, me.actor());
    }

}
