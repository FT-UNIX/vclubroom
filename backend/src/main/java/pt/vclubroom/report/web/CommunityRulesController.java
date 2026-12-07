package pt.vclubroom.report.web;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.report.application.CommunityRules;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** E42-S10: /rules reads the newest version (public: SecurityConfig lets anyone call /api/public/**); admins publish. */
@RestController
class CommunityRulesController {

    record PublishRequest(@NotNull Integer baseVersion, @Size(max = CommunityRules.MAX_BODY + 1000) String body,
                          @Size(max = CommunityRules.MAX_NOTE + 100) String note, boolean tellEveryone) { }

    private final CommunityRules rules;

    CommunityRulesController(CommunityRules rules) {
        this.rules = rules;
    }

    @GetMapping("/api/public/community-rules")
    CommunityRules.Current current() {
        return rules.current();
    }

    @GetMapping("/api/admin/community-rules/versions")
    List<CommunityRules.VersionSummary> history(@AuthenticationPrincipal AuthenticatedUser me) {
        return rules.history(me.actor());
    }

    @GetMapping("/api/admin/community-rules/versions/{version}")
    CommunityRules.Version version(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("version") int version) {
        return rules.version(me.actor(), version);
    }

    @PutMapping("/api/admin/community-rules")
    CommunityRules.Current publish(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody PublishRequest request) {
        return rules.publish(me.actor(), request.baseVersion(), request.body(), request.note(), request.tellEveryone());
    }
}
