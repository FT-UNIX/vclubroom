package pt.vclubroom.identity.application;

import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.TooManyTriesException;

/**
 * #1331 (F369-7, AW-3): every place that asks for a signed-in person's password checks it here, so a wrong one counts
 * like a wrong login. Ten wrong in 15 minutes pause password checks for that account for 15 minutes from the tenth;
 * tries during the pause are refused without counting, so nobody can keep it paused, and an empty password doesn't
 * count either (F404-4). Keyed by user id, never by a name: a rename would reset the count, and someone taking the
 * old name would inherit it (F404-3). The login throttle (#1165) maps the login name to the user id and shares these
 * keys.
 */
@Component
public class PasswordCheck {

    static final int TRIES = 10;
    static final Duration WINDOW = Duration.ofMinutes(15);
    static final Duration PAUSE = Duration.ofMinutes(15);

    private final StringRedisTemplate redis;
    private final PasswordEncoder passwords;

    PasswordCheck(StringRedisTemplate redis, PasswordEncoder passwords) {
        this.redis = redis;
        this.passwords = passwords;
    }

    static String triesKey(UUID userId) {
        return "password-tries:" + userId;
    }

    static String pausedKey(UUID userId) {
        return "password-paused:" + userId;
    }

    /** PASSWORD_WRONG (400) for a wrong or missing one; PASSWORD_PAUSED (429) while paused. */
    public void check(User user, String password) {
        UUID id = user.id();
        Long left = redis.getExpire(pausedKey(id), TimeUnit.SECONDS);
        if (left != null && left > 0) {
            long minutes = Math.max(1, (left + 59) / 60);
            throw new TooManyTriesException("PASSWORD_PAUSED", "Too many tries. Wait " + minutes + (minutes == 1 ? " minute" : " minutes")
                + " and try again, or reset your password.", left);
        }
        if (password == null || password.isEmpty()) {
            throw new InvalidRequestException("PASSWORD_WRONG", "That password isn't right.");     // F404-4: not a try
        }
        if (user.passwordHash() != null && passwords.matches(password, user.passwordHash())) {
            redis.delete(triesKey(id));
            return;
        }
        Long tries = redis.opsForValue().increment(triesKey(id));
        if (tries != null && tries == 1) {
            redis.expire(triesKey(id), WINDOW);
        }
        if (tries != null && tries >= TRIES) {
            redis.opsForValue().setIfAbsent(pausedKey(id), "1", PAUSE);
            redis.delete(triesKey(id));
        }
        throw new InvalidRequestException("PASSWORD_WRONG", "That password isn't right.");
    }
}
