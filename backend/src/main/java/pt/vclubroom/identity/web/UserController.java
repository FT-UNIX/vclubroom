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
    private final pt.vclubroom.identity.api.Blocks blocks;

    UserController(UserDirectoryService directory, pt.vclubroom.identity.api.Blocks blocks) {
        this.directory = directory;
        this.blocks = blocks;
    }

    @GetMapping
    List<UserSummary> search(@org.springframework.security.core.annotation.AuthenticationPrincipal
                             pt.vclubroom.shared.security.AuthenticatedUser me,
                             @RequestParam(name = "query", defaultValue = "") String query,
                             @RequestParam(name = "limit", defaultValue = "10") int limit) {
        // #1334: nobody blocked either way shows up, so a block can't be found out (or got around) by searching.
        java.util.Set<UUID> hidden = new java.util.HashSet<>(blocks.blockedBy(me.userId()));
        hidden.addAll(blocks.blockersOf(me.userId()));
        int wanted = Math.clamp(limit, 1, 20);
        return directory.search(query, 20).stream().filter(u -> !hidden.contains(u.id())).limit(wanted).toList();
    }

    @GetMapping("/{userId}")
    UserSummary user(@PathVariable("userId") UUID userId) {
        return directory.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "User not found"));
    }
}
