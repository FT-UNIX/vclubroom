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
    private final pt.vclubroom.shared.config.Cutover cutover;
    private final java.time.Clock clock;

    MeController(UserDirectoryService userDirectory, LocalAccountService accounts,
                 pt.vclubroom.shared.config.Cutover cutover, java.time.Clock clock) {
        this.userDirectory = userDirectory;
        this.accounts = accounts;
        this.cutover = cutover;
        this.clock = clock;
    }

    /** Both principals (42 and local) implement AuthenticatedUser, so this works for every login type. */
    @GetMapping
    MeResponse me(@AuthenticationPrincipal AuthenticatedUser me, jakarta.servlet.http.HttpServletRequest request) {
        // #1610: a login from before the cut-over ends 7 days after it (the AN-1 banner); null for any other login
        jakarta.servlet.http.HttpSession session = request.getSession(false);
        return userDirectory.requireMe(me.userId())
            .withSessionEndsAt(session == null ? null : cutover.sessionEndsAt(
                pt.vclubroom.identity.infrastructure.security.SessionClockFilter.started(session), clock.instant()));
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
            pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.currentSessionId(http), Boolean.TRUE.equals(request.removeAccess()));
    }
}
