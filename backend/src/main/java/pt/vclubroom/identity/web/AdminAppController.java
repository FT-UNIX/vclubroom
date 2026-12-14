package pt.vclubroom.identity.web;

import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.audit.api.AuditTrail;
import pt.vclubroom.identity.application.AppView;
import pt.vclubroom.identity.application.OAuthAppService;
import pt.vclubroom.identity.application.OAuthAppService.AdminAppView;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Admin › Apps (E31-S03): every registered app, and which are trusted club platforms. /api/admin is admins only. */
@RestController
class AdminAppController {

    /** reason (#496, U-21/R9A): why, for the audit log; required. */
    record TrustRequest(boolean trusted, String reason) { }

    private final OAuthAppService apps;
    private final AuditTrail audit;

    AdminAppController(OAuthAppService apps, AuditTrail audit) {
        this.apps = apps;
        this.audit = audit;
    }

    @GetMapping("/api/admin/apps")
    List<AdminAppView> adminApps() {
        return apps.all();
    }

    @PatchMapping("/api/admin/apps/{appId}")
    @Transactional
    AppView trustApp(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("appId") String appId, @RequestBody TrustRequest request) {
        String reason = pt.vclubroom.shared.error.AuditReasons.require(request.reason());   // #496: before acting
        AppView app = apps.setTrusted(appId, request.trusted());
        audit.record(me.userId(), request.trusted() ? "APP_TRUSTED" : "APP_UNTRUSTED", "APP", appId, app.name(),
            java.util.Map.of("reason", reason));
        return app;
    }
}
