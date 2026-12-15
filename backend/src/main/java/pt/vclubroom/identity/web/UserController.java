package pt.vclubroom.identity.web;

import java.util.List;
import java.util.UUID;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.identity.application.UserDirectoryService;
import pt.vclubroom.shared.error.NotFoundException;

/** Finding people: only the public summary (login, name, avatar), never emails. /api/** requires a login. */
@RestController
@RequestMapping("/api/users")
class UserController {

    private final UserDirectoryService directory;

    private final pt.vclubroom.identity.api.ProfileAccess profiles;

    UserController(UserDirectoryService directory, pt.vclubroom.identity.api.ProfileAccess profiles) {
        this.profiles = profiles;
        this.directory = directory;
    }

    @GetMapping
    List<UserSummary> search(@org.springframework.security.core.annotation.AuthenticationPrincipal
                             pt.vclubroom.shared.security.AuthenticatedUser me,
                             @RequestParam(name = "query", defaultValue = "") String query,
                             @RequestParam(name = "limit", defaultValue = "10") int limit) {
        // #1334, #1629: nobody blocked either way shows up (so a block can't be found out or got around by searching),
        // left out in the query itself, before the limit
        return directory.search(me.userId(), query, limit);
    }

    @GetMapping("/{userId}")
    UserSummary user(@org.springframework.security.core.annotation.AuthenticationPrincipal
                     pt.vclubroom.shared.security.AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        // #1630 (PF-1, NX-3): merged into another account (by id: an old notice, DM row or report) or blocked by them
        // answers exactly as a missing one; by name, E37-S04's old names still lead on
        profiles.require(me.userId(), userId);
        return directory.findUnmergedById(userId).orElseThrow(pt.vclubroom.identity.api.ProfileAccess::notAvailable);
    }
}
