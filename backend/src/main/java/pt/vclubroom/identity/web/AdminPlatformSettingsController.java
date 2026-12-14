package pt.vclubroom.identity.web;

import java.util.Map;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.audit.api.AuditTrail;
import pt.vclubroom.identity.application.ClubroomNameService;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.security.AuthenticatedUser;

/** Admin › Settings › "42 logins on profiles" (U-15): SHOWN or HIDDEN, with a reason, audited. */
@RestController
class AdminPlatformSettingsController {

    record FortyTwoLogins(String mode, int toRename) { }

    record SwitchRequest(String mode, String reason) { }

    record Switched(String mode, int affected) { }

    private final ClubroomNameService names;
    private final AuditTrail audit;

    AdminPlatformSettingsController(ClubroomNameService names, AuditTrail audit) {
        this.names = names;
        this.audit = audit;
    }

    /** toRename: how many get a made-up name if logins are hidden now (for the confirm dialog). */
    @GetMapping("/api/admin/settings/forty-two-logins")
    FortyTwoLogins get() {
        return new FortyTwoLogins(names.mode(), names.toRename());
    }

    @PutMapping("/api/admin/settings/forty-two-logins")
    @Transactional
    Switched change(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody SwitchRequest request) {
        if (request == null || request.reason() == null || request.reason().isBlank()) {
            throw new InvalidRequestException("REASON_REQUIRED", "Add a reason. It goes in the audit log.");
        }
        String before = names.mode();
        int affected = names.switchTo(request.mode());
        String after = names.mode();
        if (!before.equals(after)) {
            audit.record(me.userId(), "FT_LOGINS_" + after, "PLATFORM", "ft_logins_on_profiles", null,
                Map.of("reason", request.reason().strip(), "affected", String.valueOf(affected)));
        }
        return new Switched(after, affected);
    }
}
