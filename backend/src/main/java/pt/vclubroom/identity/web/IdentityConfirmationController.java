package pt.vclubroom.identity.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.IdentityConfirmation;
import pt.vclubroom.identity.application.SessionRevocationService;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.AuthenticatedUser;

/**
 * #1188 (SD-1, SD-2): confirming it's you on this session, and logging out every other one. Sessions only (the
 * scope check lists both as not for tokens).
 */
@RestController
class IdentityConfirmationController {

    private final IdentityConfirmation confirmation;
    private final SessionRevocationService sessions;
    private final Clock clock;

    IdentityConfirmationController(IdentityConfirmation confirmation, SessionRevocationService sessions,
                                   Clock clock) {
        this.confirmation = confirmation;
        this.sessions = sessions;
        this.clock = clock;
    }

    record Proof(String password, String code) { }

    /** When this session logged in with 42, or null when it didn't: a 42 login stands in for a password (SD-2b). */
    public static Instant fortyTwoAt(HttpServletRequest http) {
        HttpSession session = http.getSession(false);
        return session != null && session.getAttribute(SecondFactorSessions.AMR) instanceof String amr
            && amr.startsWith("ext") && session.getAttribute(SecondFactorSessions.AUTH_TIME) instanceof Instant at ? at : null;
    }

    @PostMapping("/api/me/confirm-identity")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void confirm(@AuthenticationPrincipal AuthenticatedUser me, @RequestBody Proof proof, HttpServletRequest http) {
        confirmation.confirm(me.userId(), proof == null ? null : proof.password(), proof == null ? null : proof.code(),
            fortyTwoAt(http));
        http.getSession().setAttribute(SecondFactorSessions.CONFIRMED_AT, clock.instant());
        pt.vclubroom.identity.infrastructure.security.SessionClockFilter.handOff(http.getSession());   // #1610: a new proof
    }

    record LoggedOut(int loggedOut) { }

    /** SD-1: "Log out other devices", for everyone; this browser stays. Behind the SD-2 check. */
    @PostMapping("/api/me/sessions/log-out-others")
    LoggedOut logOutOthers(@AuthenticationPrincipal AuthenticatedUser me, HttpServletRequest http) {
        confirmation.requireFresh(lastProof(http));
        int gone = sessions.revokeAllExcept(me.userId(), currentId(http));
        if (gone > 0) {
            confirmation.tell(me.userId(), "OTHER_DEVICES_LOGGED_OUT", null);
        }
        return new LoggedOut(gone);
    }

    /** SD-1's "Your sessions": this browser first, then by last activity. */
    @GetMapping("/api/me/sessions")
    List<SessionRevocationService.SessionView> list(@AuthenticationPrincipal AuthenticatedUser me, HttpServletRequest http) {
        return sessions.list(me.userId(), currentId(http));
    }

    /**
     * Logs one of my browsers out (its row's Log out). #1188: no fresh proof and no notice, unlike "Log out other
     * devices": ending one listed session only takes access away, never gives any, and the browser it ends is signed
     * out at its next request (its pushes stop too, #541). Someone at an open browser could at most log its owner out
     * of another device, which the owner sees there at once; asking for proof would add a step to the one thing a
     * person who finds a session they don't know should do quickly. The asymmetry with "Log out other devices", which
     * is gated, is intended (#1188 security review): ending every other session at once is the sweeping action a
     * stranger at an open browser could use against the owner; ending one, which the owner picks from the list, isn't.
     */
    @DeleteMapping("/api/me/sessions/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void end(@AuthenticationPrincipal AuthenticatedUser me, @PathVariable("id") String id) {
        if (!sessions.end(me.userId(), id)) {
            throw new NotFoundException("SESSION_NOT_FOUND", "That session already ended.");
        }
    }

    private static String currentId(HttpServletRequest http) {
        return pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.currentSessionId(http);   // #1610 B: a Rust session too
    }

    /** The later of this session's sign-in and its last confirmation. */
    static Instant lastProof(HttpServletRequest http) {
        return pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter.lastProof(http);   // #1610 B
    }
}
