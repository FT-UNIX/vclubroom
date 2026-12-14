package pt.vclubroom.ops.web;

import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.ops.application.NeedsYou;
import pt.vclubroom.ops.application.NeedsYouService;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** #1251 (AR-2): one count per kind of what's waiting. SecurityConfig limits /api/admin/** to admins. */
@RestController
class NeedsYouController {

    private final NeedsYouService needsYou;

    NeedsYouController(NeedsYouService needsYou) {
        this.needsYou = needsYou;
    }

    @GetMapping("/api/admin/needs-you")
    NeedsYou counts(@AuthenticationPrincipal AuthenticatedUser me) {
        return needsYou.of(me.userId());
    }
}
