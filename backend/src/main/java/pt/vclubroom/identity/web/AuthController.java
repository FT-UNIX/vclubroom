package pt.vclubroom.identity.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.web.authentication.session.ChangeSessionIdAuthenticationStrategy;
import org.springframework.security.web.authentication.session.SessionAuthenticationStrategy;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.identity.application.TwoFactorService;
import pt.vclubroom.identity.application.UserDirectoryService;
import pt.vclubroom.identity.infrastructure.security.LocalPrincipal;
import pt.vclubroom.identity.infrastructure.security.SecondFactorPending;
import pt.vclubroom.identity.infrastructure.security.SecondFactorSessions;
import pt.vclubroom.identity.web.dto.MeResponse;
import pt.vclubroom.shared.error.ConflictException;

@RestController
@RequestMapping("/api/auth")
class AuthController {

    record LoginRequest(@NotBlank String username, @NotBlank String password) { }

    /** One of the two: a code from the app, or a recovery code. */
    record SecondFactorRequest(@Size(max = 16) String code, @Size(max = 32) String recoveryCode) { }

    /** Whether this session's sign-in waits for a code (after a reload of the code page, or Login with 42). */
    record SecondFactorState(boolean waiting) { }

    private final AuthenticationManager localAuthenticationManager;
    private final UserDirectoryService userDirectory;
    private final SecondFactorSessions secondFactor;
    private final TwoFactorService twoFactor;
    private final pt.vclubroom.identity.application.LoginThrottle throttle;
    private final SessionAuthenticationStrategy sessionStrategy = new ChangeSessionIdAuthenticationStrategy();

    AuthController(@Qualifier("localAuthenticationManager") AuthenticationManager localAuthenticationManager,
                   UserDirectoryService userDirectory, SecondFactorSessions secondFactor, TwoFactorService twoFactor,
                   pt.vclubroom.identity.infrastructure.security.TemporaryPasswords temporary,
                   pt.vclubroom.identity.application.LoginThrottle throttle) {
        this.throttle = throttle;
        this.localAuthenticationManager = localAuthenticationManager;
        this.userDirectory = userDirectory;
        this.secondFactor = secondFactor;
        this.twoFactor = twoFactor;
        this.temporary = temporary;
    }

    /** #1081: whether this login used a temporary password (the session may then only change it). */
    private final pt.vclubroom.identity.infrastructure.security.TemporaryPasswords temporary;

    /** Called once by the SPA at startup; the CSRF handler writes the XSRF-TOKEN cookie on the response. */
    @GetMapping("/csrf")
    ResponseEntity<Void> csrf() {
        return ResponseEntity.noContent().build();
    }

    /**
     * The password step. With a second factor on, the answer is 401 TWO_FACTOR_REQUIRED and the session waits for
     * POST /api/auth/two-factor; otherwise the person is signed in.
     */
    @PostMapping("/login")
    MeResponse login(@Valid @RequestBody LoginRequest body, HttpServletRequest request, HttpServletResponse response) {
        String subject = throttle.subject(body.username());               // #1165: per account, on top of nginx's per address
        throttle.requireNotPaused(subject);                               // 429 PASSWORD_PAUSED, the password unread
        Authentication checked;
        try {
            checked = localAuthenticationManager.authenticate(    // the name as the throttle counts it (the code review)
                UsernamePasswordAuthenticationToken.unauthenticated(body.username() == null ? null : body.username().strip(),
                    body.password()));
        } catch (org.springframework.security.authentication.DisabledException e) {
            throttle.right(subject);                                      // the password was right (#1215)
            throw e;
        } catch (AuthenticationException e) {
            throttle.wrong(subject);
            throw e;
        }
        throttle.right(subject);

        UserDetails details = (UserDetails) checked.getPrincipal();
        MeResponse me = userDirectory.requireMeByLogin(details.getUsername());
        LocalPrincipal principal = new LocalPrincipal(me.id(), me.login(), me.admin(), temporary.mustChange(me.id()));
        Authentication authenticated =
            UsernamePasswordAuthenticationToken.authenticated(principal, null, checked.getAuthorities());

        sessionStrategy.onAuthentication(authenticated, request, response);   // session fixation protection
        if (secondFactor.signIn(authenticated, request, response)) {          // persisted to the Redis session
            throw new SecondFactorRequired();
        }
        userDirectory.recordLogin(me.id());
        return me;
    }

    @GetMapping("/two-factor")
    SecondFactorState secondFactorState() {
        return new SecondFactorState(secondFactor.waiting().isPresent());
    }

    /** The second step (E23-S02): the right code completes the sign-in, under a new session id. */
    @PostMapping("/two-factor")
    MeResponse secondFactor(@Valid @RequestBody SecondFactorRequest body, HttpServletRequest request,
                            HttpServletResponse response) {
        SecondFactorPending pending = secondFactor.waiting()
            .orElseThrow(() -> new ConflictException("NO_SIGN_IN_WAITING", "Sign in again: this sign-in has ended."));
        twoFactor.verify(pending.userId(), body.code(), body.recoveryCode());   // 400 wrong, 422 locked
        secondFactor.complete(pending, request, response);
        userDirectory.recordLogin(pending.userId());
        return userDirectory.requireMe(pending.userId());
    }

    /**
     * #1215 (FD-1, MO-4): the right password for a disabled account says so; the check runs after the password's
     * (SecurityConfig), so nobody learns it without the password.
     */
    @ExceptionHandler(org.springframework.security.authentication.DisabledException.class)
    ProblemDetail disabled(org.springframework.security.authentication.DisabledException ex) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.FORBIDDEN,
            "This account is disabled. If you think that's a mistake, tell us.");
        pd.setProperty("code", "ACCOUNT_DISABLED");
        return pd;
    }

    /** Same answer for unknown user and wrong password: no account enumeration. */
    @ExceptionHandler(AuthenticationException.class)
    ProblemDetail badCredentials(AuthenticationException ex) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(HttpStatus.UNAUTHORIZED, "Invalid username or password.");
        pd.setProperty("code", "INVALID_CREDENTIALS");
        return pd;
    }

    @ExceptionHandler(SecondFactorRequired.class)
    ProblemDetail secondFactorRequired(SecondFactorRequired ex) {
        return SecondFactorSessions.requiredProblem();
    }

    /** The password was right, and the account has a second factor. */
    static class SecondFactorRequired extends RuntimeException {
        SecondFactorRequired() {
            super("A code from the authenticator app is needed", null, false, false);
        }
    }
}
