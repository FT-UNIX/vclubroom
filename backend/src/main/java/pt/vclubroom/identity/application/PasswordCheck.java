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
 * old name would inherit it (F404-3). The login form (#1165, {@link LoginThrottle}) counts in the same keys: a name
 * that's an account with a password counts under its id, so ten wrong anywhere pause both; any other name under its
 * hash, so a pause looks the same whether or not the account exists.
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
        return triesKey(userId.toString());
    }

    static String pausedKey(UUID userId) {
        return pausedKey(userId.toString());
    }

    /** subject: a user id, or (#1165) "name:" and a login name's hash. */
    static String triesKey(String subject) {
        return "password-tries:" + subject;
    }

    static String pausedKey(String subject) {
        return "password-paused:" + subject;
    }

    /** PASSWORD_WRONG (400) for a wrong or missing one; PASSWORD_PAUSED (429) while paused. */
    public void check(User user, String password) {
        String id = user.id().toString();
        requireNotPaused(id);
        if (password == null || password.isEmpty()) {
            throw new InvalidRequestException("PASSWORD_WRONG", "That password isn't right.");     // F404-4: not a try
        }
        if (user.passwordHash() != null && passwords.matches(password, user.passwordHash())) {
            right(id);
            return;
        }
        wrong(id);
        throw new InvalidRequestException("PASSWORD_WRONG", "That password isn't right.");
    }

    /** PASSWORD_PAUSED (429) while this subject's password checks are paused, in the same words for anyone. */
    void requireNotPaused(String subject) {
        Long left = redis.getExpire(pausedKey(subject), TimeUnit.SECONDS);
        if (left != null && left > 0) {
            long minutes = Math.max(1, (left + 59) / 60);
            throw new TooManyTriesException("PASSWORD_PAUSED", "Too many tries. Wait " + minutes + (minutes == 1 ? " minute" : " minutes")
                + " and try again, or reset your password.", left);
        }
    }

    /**
     * A wrong one counted; true when the tries reached {@link #TRIES} (the count starts again): this subject is paused
     * then, if it wasn't already. The code review on #1165: true every time the count is reached, not only when this
     * subject's pause is new, so a second name of a paused account gets its own pause too.
     */
    boolean wrong(String subject) {
        Long tries = redis.opsForValue().increment(triesKey(subject));
        if (tries != null && tries == 1) {
            redis.expire(triesKey(subject), WINDOW);
        }
        if (tries != null && tries >= TRIES) {
            redis.delete(triesKey(subject));
            redis.opsForValue().setIfAbsent(pausedKey(subject), "1", PAUSE);
            return true;
        }
        return false;
    }

    /** #1165: a pause on this subject too (a login name whose account was just paused). */
    void pause(String subject) {
        redis.opsForValue().setIfAbsent(pausedKey(subject), "1", PAUSE);
    }

    /** The right one: the count starts again. */
    void right(String subject) {
        redis.delete(triesKey(subject));
    }
}
