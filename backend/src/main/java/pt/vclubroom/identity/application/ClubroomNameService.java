package pt.vclubroom.identity.application;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.HandleRules;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.ClubroomNameNotice;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ConflictException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Clubroom names and whether 42 logins show (U-15 / E37-S05, owner 2026-12-04). One platform setting: SHOWN (everyone's
 * 42 login shows, the launch value) or HIDDEN (profiles show the Clubroom name; each person may show their login). An
 * admin's per-person choice wins in both modes and locks the person's own switch.
 */
@Service
public class ClubroomNameService {

    public static final String SHOWN = "SHOWN";
    public static final String HIDDEN = "HIDDEN";
    static final String SETTING = "ft_logins_on_profiles";
    static final Duration COOLDOWN = Duration.ofDays(30);

    /** What Settings › Profile shows. lockedBy: null, PLATFORM (logins show for everyone) or ADMIN. */
    public record MyName(String handle, Instant changeableFrom, String fortyTwoLogin, boolean showFortyTwoLogin,
                         String platformMode, String lockedBy) { }

    private final UserRepository users;
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final ApplicationEventPublisher events;
    private final pt.vclubroom.audit.api.AuditTrail audit;

    ClubroomNameService(UserRepository users, JdbcTemplate jdbc, Clock clock, ApplicationEventPublisher events,
                        pt.vclubroom.audit.api.AuditTrail audit) {
        this.users = users;
        this.jdbc = jdbc;
        this.clock = clock;
        this.events = events;
        this.audit = audit;
    }

    /** SHOWN or HIDDEN. */
    @Transactional(readOnly = true)
    public String mode() {
        return jdbc.query("select value from identity.platform_settings where key = ?", (rs, n) -> rs.getString(1), SETTING)
            .stream().findFirst().orElse(SHOWN);
    }

    public boolean platformShows() {
        return SHOWN.equals(mode());
    }

    @Transactional(readOnly = true)
    public MyName mine(UUID userId) {
        return view(load(userId), mode());
    }

    /** Settings › Profile: pick another Clubroom name, once every 30 days. */
    @Transactional
    public MyName change(UUID userId, String raw) {
        User user = load(userId);
        String handle = HandleRules.normalize(raw);
        if (handle.equals(user.handle())) {
            return view(user, mode());
        }
        Instant now = clock.instant();
        if (user.handleChangedAt() != null && user.handleChangedAt().plus(COOLDOWN).isAfter(now)) {
            throw new BusinessRuleException("HANDLE_COOLDOWN", "You can change it again on "
                + user.handleChangedAt().plus(COOLDOWN) + ".");
        }
        check(handle, user.id());
        retire(user.handle(), user.id(), now);
        user.changeHandle(handle, false, now);
        return view(user, mode());
    }

    /** "Show my 42 login on my profile": only while logins are hidden and no admin decided for them. */
    @Transactional
    public MyName chooseShowFortyTwoLogin(UUID userId, boolean show) {
        User user = load(userId);
        String mode = mode();
        String locked = lockedBy(user, mode);
        if (locked != null) {
            throw new BusinessRuleException("FT_LOGIN_LOCKED", "ADMIN".equals(locked)
                ? "An admin hid your 42 login." : "Admins show 42 logins for everyone.");
        }
        if (user.ftLogin() == null) {
            throw new BusinessRuleException("FORTY_TWO_NOT_LINKED", "This account isn't linked to 42.");
        }
        user.chooseShowFtLogin(show, clock.instant());
        return view(user, mode);
    }

    /** How many people a switch to HIDDEN gives a made-up name to (for the confirm dialog). */
    @Transactional(readOnly = true)
    public int toRename() {
        return users.findLinkedWithHandleEqualToFtLogin().size();
    }

    /**
     * The admin switch. To HIDDEN: everyone whose Clubroom name is their 42 login gets one made from their display name,
     * and is told. To SHOWN: everyone whose login was hidden is told it shows again. Returns how many were affected.
     */
    @Transactional
    public int switchTo(String rawMode) {
        String target = rawMode == null ? "" : rawMode.strip().toUpperCase(Locale.ROOT);
        if (!SHOWN.equals(target) && !HIDDEN.equals(target)) {
            throw new InvalidRequestException("INVALID_MODE", "Choose whether the 42 login shows: SHOWN or HIDDEN.");
        }
        String current = mode();
        if (target.equals(current)) {
            return 0;
        }
        Instant now = clock.instant();
        int affected = 0;
        if (HIDDEN.equals(target)) {
            for (User user : users.findLinkedWithHandleEqualToFtLogin()) {
                if (user.ftLoginVisible(false)) {
                    continue;                                                // they show it anyway (or an admin does)
                }
                user.changeHandle(generate(user.displayName(), user.id()), true, now);
                users.saveAndFlush(user);
                events.publishEvent(new ClubroomNameNotice(user.id(), "NAME_ASSIGNED", user.handle(), user.ftLogin(), now));
                affected++;
            }
        } else {
            for (User user : users.findLinked()) {
                if (!user.ftLoginVisible(false) && user.ftLoginOverride() == null) {
                    events.publishEvent(new ClubroomNameNotice(user.id(), "SHOWN_AGAIN", user.handle(), user.ftLogin(), now));
                    affected++;
                }
            }
        }
        jdbc.update("update identity.platform_settings set value = ?, updated_at = now() where key = ?", target, SETTING);
        return affected;
    }

    /** An admin's per-person choice: SHOWN, HIDDEN or "" (back to the platform's). The person is told. */
    @Transactional
    public User overrideFortyTwoLogin(UUID userId, String raw) {
        String value = raw == null || raw.isBlank() ? null : raw.strip().toUpperCase(Locale.ROOT);
        if (value != null && !SHOWN.equals(value) && !HIDDEN.equals(value)) {
            throw new InvalidRequestException("INVALID_VISIBILITY", "Choose whether their 42 login shows: SHOWN or HIDDEN, or null to follow Clubroom's setting.");
        }
        User user = load(userId);
        if (user.ftLogin() == null) {
            throw new BusinessRuleException("FORTY_TWO_NOT_LINKED", "This account isn't linked to 42.");
        }
        boolean platformShows = platformShows();
        boolean before = user.ftLoginVisible(platformShows);
        Instant now = clock.instant();
        user.overrideFtLoginVisibility(value, now);
        boolean after = user.ftLoginVisible(platformShows);
        if (!after && user.handle().equalsIgnoreCase(user.ftLogin())) {           // hiding it must hide it from the name too
            user.changeHandle(generate(user.displayName(), user.id()), true, now);
        }
        if (before != after) {
            events.publishEvent(new ClubroomNameNotice(user.id(), after ? "SHOWN_BY_ADMIN" : "HIDDEN_BY_ADMIN", user.handle(),
                user.ftLogin(), now));
        }
        return user;
    }

    /**
     * A new 42 account: it takes back its login from anyone who chose it as their Clubroom name first (FD-12); while
     * logins are hidden, its own name is made up from the start (nobody to tell).
     */
    @Transactional
    public void nameNewAccount(User user) {
        // The code review on #1172: only when the student will go by their login. While it's hidden they get a
        // made-up name, so taking it from its holder would rename them for nothing and tell them a student joined.
        if (user.ftLoginVisible(platformShows())) {
            reclaim(user, false);
        }
        boolean hidden = !platformShows() && user.ftLogin() != null && user.handle().equalsIgnoreCase(user.ftLogin());
        if (hidden || !free(user.handle(), user.id())) {                // taken: someone chose this login as their name
            user.changeHandle(generate(user.displayName(), user.id()), true, clock.instant());
        }
    }

    /**
     * #1172 (the design lead, FD-12): "a 42 login always wins" at an account's first 42 link too, while logins are
     * shown. Whoever goes by the login (another account) loses it, as at a sign-up. A prepared account takes the login
     * unless the admin already gave it a name of its own (a made-up one is temporary); a local account that links 42
     * keeps the name it chose, and its login is merely free for it to pick.
     */
    public void fortyTwoLinked(User user, boolean prepared) {
        if (!user.ftLoginVisible(platformShows())) {
            return;
        }
        reclaim(user, !prepared);                // a local account keeps its own name: the login is kept for it
        String login = user.ftLogin().toLowerCase(java.util.Locale.ROOT);
        if (prepared && user.handleAuto() && !login.equals(user.handle())) {
            user.takeOwnLogin(login, clock.instant());
        }
    }

    /**
     * FD-12 (U-166 A, #1172): a 42 student's login beats anyone's Clubroom name. Whoever goes by it gets a made-up name,
     * may pick another at once, and is told; the name isn't kept for them, and a reservation of it (someone gave it up
     * lately) ends, since it's the student's now.
     */
    private void reclaim(User student, boolean keptForThem) {
        String login = student.ftLogin();
        if (login == null) {
            return;
        }
        Instant now = clock.instant();
        users.findByHandle(login).filter(holder -> !holder.id().equals(student.id())).ifPresent(holder -> {
            String lost = holder.handle();
            holder.loseHandle(generate(holder.displayName(), holder.id(), login), now);
            users.saveAndFlush(holder);                                  // before the student's row takes the name
            // the design lead (#1172, a): at a link the student keeps their own name, so it's "kept for them"; nobody else
            // can take it while their 42 account stays linked (a linked account's 42 login is never free to others)
            events.publishEvent(new ClubroomNameNotice(holder.id(), keptForThem ? "NAME_KEPT_FOR_STUDENT" : "NAME_RECLAIMED",
                holder.handle(), lost, now));
            audit.record(student.id(), "CLUBROOM_NAME_RECLAIMED", "USER", holder.id().toString(), holder.login(),
                java.util.Map.of("name", lost, "newName", holder.handle(), "studentId", student.id().toString()));
        });
        jdbc.update("delete from identity.retired_handles where lower(handle) = lower(?)", login);
    }

    String generate(String displayName, UUID self) {
        return generate(displayName, self, null);
    }

    /** ana.lopes, then ana.lopes2, ana.lopes3…; "li" becomes li2; nothing usable becomes member2, member3… Never avoid. */
    private String generate(String displayName, UUID self, String avoid) {
        String base = HandleRules.base(displayName);
        boolean usable = base.length() >= 1 && Character.isLetterOrDigit(base.charAt(0));
        String stem = usable ? base : "member";
        if (stem.length() >= 3 && !stem.equalsIgnoreCase(avoid) && free(stem, self)) {
            return stem;
        }
        for (int n = 2; ; n++) {
            String candidate = stem + n;
            if (HandleRules.wellFormed(candidate) && !candidate.equalsIgnoreCase(avoid) && free(candidate, self)) {
                return candidate;
            }
        }
    }

    private void check(String handle, UUID self) {
        if (!HandleRules.wellFormed(handle)) {
            throw new InvalidRequestException("HANDLE_INVALID",
                "Use 3 to 30 lowercase letters, numbers, dots or underscores, starting and ending with a letter or number.");
        }
        if (HandleRules.RESERVED.contains(handle)) {
            throw new ConflictException("HANDLE_RESERVED", "That name is reserved.");
        }
        if (users.existsOtherWithFtLogin(handle, self)) {
            throw new ConflictException("HANDLE_IS_A_42_LOGIN", "That name belongs to a 42 student. Try another.");
        }
        if (!free(handle, self)) {
            throw new ConflictException("HANDLE_TAKEN", "That name is taken.");
        }
    }

    /** Nobody else's name, sign-in login or 42 login, and not recently given up by someone else. */
    private boolean free(String handle, UUID self) {
        if (HandleRules.RESERVED.contains(handle) || users.existsOtherWithHandleOrLogin(handle, self)
            || users.existsOtherWithFtLogin(handle, self)) {
            return false;
        }
        return jdbc.queryForObject("""
            select count(*) from identity.retired_handles where lower(handle) = lower(?) and user_id <> ? and until > now()""",
            Integer.class, handle, self) == 0;
    }

    private void retire(String handle, UUID owner, Instant now) {
        jdbc.update("""
            insert into identity.retired_handles (handle, user_id, until) values (?, ?, ?)
            on conflict (handle) do update set user_id = excluded.user_id, until = excluded.until""",
            handle, owner, java.sql.Timestamp.from(now.plus(COOLDOWN)));
    }

    private MyName view(User user, String mode) {
        Instant from = user.handleChangedAt() == null ? null : user.handleChangedAt().plus(COOLDOWN);
        return new MyName(user.handle(), from != null && from.isAfter(clock.instant()) ? from : null, user.ftLogin(),
            user.ftLoginVisible(SHOWN.equals(mode)), mode, lockedBy(user, mode));
    }

    private static String lockedBy(User user, String mode) {
        if (user.ftLoginOverride() != null) {
            return "ADMIN";
        }
        return SHOWN.equals(mode) ? "PLATFORM" : null;
    }

    private User load(UUID userId) {
        return users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }

    List<User> linked() {
        return users.findLinked();
    }
}
