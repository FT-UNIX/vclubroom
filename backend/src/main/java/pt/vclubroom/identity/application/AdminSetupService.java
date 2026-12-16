package pt.vclubroom.identity.application;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import pt.vclubroom.identity.domain.TwoFactor;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.TwoFactorRepository;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.FieldsInvalidException;
import pt.vclubroom.shared.error.FieldsInvalidException.FieldError;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * #1338 (FR-E1 step 1): the first admin on a fresh install chooses their name, an email for security alerts and their
 * own password, in one step, before two-factor login. The email gets a link to confirm it; confirming isn't needed to
 * go on.
 */
@Service
public class AdminSetupService {

    static final int MAX_NAME = 100;
    static final int MAX_EMAIL = 320;
    /** Something@something.something, no spaces: the link proves the rest. */
    private static final Pattern EMAIL = Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");

    private final UserRepository users;
    private final TwoFactorRepository twoFactors;
    private final LocalAccountService accounts;
    private final EmailConfirmationService confirmations;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final Clock clock;

    AdminSetupService(UserRepository users, TwoFactorRepository twoFactors, LocalAccountService accounts,
                      EmailConfirmationService confirmations, pt.vclubroom.audit.api.AuditTrail audit, Clock clock) {
        this.users = users;
        this.twoFactors = twoFactors;
        this.accounts = accounts;
        this.confirmations = confirmations;
        this.audit = audit;
        this.clock = clock;
    }

    /** Saves the three at once, then sends the confirm link: whether mail goes out on this install. */
    @Transactional
    public boolean saveAccount(UUID userId, String displayName, String email, String newPassword) {
        User user = users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
        if (!"ACCOUNT".equals(user.adminSetup())) {
            throw new ConflictException("SETUP_DONE", "This step is done.");
        }
        String name = displayName == null ? "" : displayName.strip();
        String address = email == null ? "" : email.strip();
        List<FieldError> errors = new ArrayList<>();
        if (name.isEmpty()) {
            errors.add(new FieldError("displayName", "NAME_BLANK", "Enter your name."));
        } else if (name.length() > MAX_NAME) {
            errors.add(new FieldError("displayName", "NAME_TOO_LONG", "Use " + MAX_NAME + " characters or fewer."));
        }
        if (address.length() > MAX_EMAIL || !EMAIL.matcher(address).matches()) {
            errors.add(new FieldError("email", "EMAIL_INVALID", "Enter an email address, like ana@example.com."));
        }
        if (newPassword == null || newPassword.length() < LocalAccountService.MIN_PASSWORD) {
            errors.add(new FieldError("newPassword", "PASSWORD_TOO_SHORT",
                "Passwords need at least " + LocalAccountService.MIN_PASSWORD + " characters."));
        } else if (newPassword.getBytes(StandardCharsets.UTF_8).length > LocalAccountService.MAX_PASSWORD_BYTES) {
            errors.add(new FieldError("newPassword", "PASSWORD_TOO_LONG",
                "Passwords can be at most " + LocalAccountService.MAX_PASSWORD_BYTES + " bytes: about 72 letters, fewer with accents or emoji."));
        }
        if (!errors.isEmpty()) {
            throw new FieldsInvalidException(errors);
        }
        // #1841: two-factor turned on from Settings meanwhile ends the setup here (the Rust port of this step must too)
        boolean twoFactorOn = twoFactors.findById(userId).map(TwoFactor::isOn).orElse(false);
        user.finishAccountStep(name, address, accounts.encodeForSignInMethods(newPassword), twoFactorOn, clock.instant());
        audit.record(userId, "ADMIN_SETUP_ACCOUNT", "USER", userId.toString(), user.login(),
            Map.of("step", "ACCOUNT", "by", "own setup"));
        return confirmations.send(userId, address);
    }
}
