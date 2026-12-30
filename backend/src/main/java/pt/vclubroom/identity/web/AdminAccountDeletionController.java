package pt.vclubroom.identity.web;

import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.AccountDeletionService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * #1226: an admin carries out a deletion (U-93 A) by hand, with the person's Clubroom name typed and a reason. The
 * account becomes a "Deleted account" placeholder; it can't be undone. SecurityConfig limits /api/admin/** to admins.
 */
@RestController
class AdminAccountDeletionController {

    record DeleteAccountRequest(String confirmName, String reason, tools.jackson.databind.JsonNode ticketNumber) { }   // the Help request, optional

    private final AccountDeletionService deletions;

    AdminAccountDeletionController(AccountDeletionService deletions) {
        this.deletions = deletions;
    }

    @PostMapping("/api/admin/users/{userId}/delete")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId,
                @RequestBody DeleteAccountRequest request) {
        deletions.delete(me.actor(), userId, request.confirmName(), request.reason(), request.ticketNumber());
    }
}
