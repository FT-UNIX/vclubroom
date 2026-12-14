package pt.vclubroom.social.web;

import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.shared.security.AuthenticatedUser;
import pt.vclubroom.social.application.ProfileLook;
import pt.vclubroom.social.application.ProfileLookService;

/** The profile look (E32-S09). From the app only (ApiScopes). */
@RestController
class ProfileLookController {

    private final ProfileLookService looks;

    private final pt.vclubroom.identity.api.ProfileAccess profiles;

    ProfileLookController(ProfileLookService looks, pt.vclubroom.identity.api.ProfileAccess profiles) {
        this.profiles = profiles;
        this.looks = looks;
    }

    @GetMapping("/api/users/{userId}/look")
    ProfileLook profileLook(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("userId") UUID userId) {
        profiles.require(me.userId(), userId);                              // #1630 (PF-1)
        return looks.of(me.userId(), userId);
    }

    @PutMapping("/api/me/look")
    ProfileLook changeProfileLook(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody ProfileLook look) {
        return looks.change(me.userId(), look);
    }
}
