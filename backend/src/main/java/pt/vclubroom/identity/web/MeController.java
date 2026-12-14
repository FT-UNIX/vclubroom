package pt.vclubroom.identity.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.LocalAccountService;
import pt.vclubroom.identity.application.UserDirectoryService;
import pt.vclubroom.identity.web.dto.ChangePasswordRequest;
import pt.vclubroom.identity.web.dto.MeResponse;
import pt.vclubroom.shared.security.AuthenticatedUser;

@RestController
@RequestMapping("/api/me")
class MeController {

    private final UserDirectoryService userDirectory;
    private final LocalAccountService accounts;

    MeController(UserDirectoryService userDirectory, LocalAccountService accounts) {
        this.userDirectory = userDirectory;
        this.accounts = accounts;
    }

    /** Both principals (42 and local) implement AuthenticatedUser, so this works for every login type. */
    @GetMapping
    MeResponse me(@AuthenticationPrincipal AuthenticatedUser me) {
        return userDirectory.requireMe(me.userId());
    }

    record ProfileRequest(@Size(max = 600) String bio) { }

    /** Settings › Profile (E24-S01): the bio on your profile page. */
    @PutMapping("/profile")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changeProfile(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody ProfileRequest request) {
        userDirectory.changeBio(me.userId(), request.bio());
    }

    /** E37-S02: the one-time welcome was seen. */
    @org.springframework.web.bind.annotation.PostMapping("/welcome-seen")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void welcomeSeen(@AuthenticationPrincipal AuthenticatedUser me) {
        userDirectory.welcomeSeen(me.userId());
    }

    /** #1236 RD-5 (AN-3): the "Clubroom has been updated" card's Dismiss; See what's new doesn't dismiss it. */
    @org.springframework.web.bind.annotation.PostMapping("/update-card/dismiss")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void dismissUpdateCard(@AuthenticationPrincipal AuthenticatedUser me) {
        userDirectory.dismissUpdateCard(me.userId());
    }

    /** Local accounts only (E15-S02): this browser stays logged in, the others are logged out. */
    @PutMapping("/password")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void changePassword(@AuthenticationPrincipal AuthenticatedUser me, @Valid @RequestBody ChangePasswordRequest request,
                        HttpServletRequest http) {
        HttpSession session = http.getSession(false);
        accounts.changeOwnPassword(me.userId(), request.currentPassword(), request.newPassword(),
            session == null ? null : session.getId(), Boolean.TRUE.equals(request.removeAccess()));
    }
}
