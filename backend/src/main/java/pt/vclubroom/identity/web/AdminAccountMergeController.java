package pt.vclubroom.identity.web;

import java.util.List;
import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.AccountMergeService;
import pt.vclubroom.shared.merge.MergeCount;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * E37-S04: merging a duplicate account into the one a person keeps, from Admin › People. The dry run first (GET), then
 * the merge with the kept account's login typed and a reason (POST). SecurityConfig limits /api/admin/** to admins.
 */
@RestController
class AdminAccountMergeController {

    record MergeRequest(UUID mergeInId, String confirmLogin, String reason) { }

    record MergeResult(List<MergeCount> moved) { }

    private final AccountMergeService merges;

    AdminAccountMergeController(AccountMergeService merges) {
        this.merges = merges;
    }

    @GetMapping("/api/admin/users/{userId}/merge")
    AccountMergeService.Preview preview(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID keepId,
                                        @RequestParam("mergeIn") UUID mergeInId) {
        return merges.preview(me.userId(), keepId, mergeInId);
    }

    @PostMapping("/api/admin/users/{userId}/merge")
    MergeResult merge(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID keepId, @RequestBody MergeRequest request) {
        if (request.mergeInId() == null) {
            throw new pt.vclubroom.shared.error.InvalidRequestException("MERGE_IN_REQUIRED", "Pick the account to merge in.");
        }
        return new MergeResult(merges.merge(me.userId(), keepId, request.mergeInId(), request.confirmLogin(), request.reason()));
    }
}
