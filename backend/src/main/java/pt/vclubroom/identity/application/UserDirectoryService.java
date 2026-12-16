package pt.vclubroom.identity.application;

import java.time.Clock;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.api.UserContact;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserProfile;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.identity.web.dto.MeResponse;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Other modules use it through the UserDirectory interface (identity.api). The MeResponse methods
 * serve only identity's own controllers; other modules never see MeResponse.
 */
@Service
@Transactional(readOnly = true)
public class UserDirectoryService implements UserDirectory {

    private final UserRepository users;
    private final TwoFactorService twoFactor;
    private final Clock clock;
    private final ClubroomNameService names;

    /** #1610 (U-321): the release line whose first start shows the update card. */
    static final String CARD_RELEASE = "1.5";

    @org.springframework.beans.factory.annotation.Autowired
    private ReleaseStarts releases;

    /** #1194: the home campus, as UserProvisioningService reads it (42 Lisboa unless set). */
    @org.springframework.beans.factory.annotation.Value("${app.forty-two.home-campus-id:"
        + pt.vclubroom.identity.domain.FortyTwoProfile.LISBOA_CAMPUS_ID + "}")
    private long homeCampusId = pt.vclubroom.identity.domain.FortyTwoProfile.LISBOA_CAMPUS_ID;

    @Override
    public boolean isGuest(UUID userId) {
        return users.findById(userId).map(u -> u.guestFrom(homeCampusId)).orElse(false);
    }

    public UserDirectoryService(UserRepository users, TwoFactorService twoFactor, Clock clock, ClubroomNameService names) {
        this.users = users;
        this.twoFactor = twoFactor;
        this.clock = clock;
        this.names = names;
    }

    @Override
    public Optional<UserSummary> findById(UUID userId) {
        boolean shows = names.platformShows();
        return users.findById(userId).map(u -> summary(u, shows));
    }

    /** #1630: as {@link #findById}, but an account merged into another is none (GET /api/users/{id}). */
    public Optional<UserSummary> findUnmergedById(UUID userId) {
        boolean shows = names.platformShows();
        return users.findById(userId).filter(u -> u.mergedInto() == null).map(u -> summary(u, shows));
    }


    /** U-15: by Clubroom name, or (local accounts, demo data) the sign-in login. */
    @Override
    public Optional<UserSummary> findByLogin(String login) {
        boolean shows = names.platformShows();
        return users.findByHandle(login).or(() -> users.findByLoginIgnoreCase(login)).map(u -> summary(u, shows));
    }

    @Override
    public Map<UUID, UserSummary> findByIds(Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        boolean shows = names.platformShows();
        return users.findByIdIn(userIds).stream()
            .map(u -> summary(u, shows))
            .collect(Collectors.toMap(UserSummary::id, Function.identity()));
    }

    @Override
    public Optional<UserContact> contactOf(UUID userId) {
        return users.findById(userId).map(u -> new UserContact(u.id(), u.email(), u.displayName(), u.isActive()));
    }

    @Override
    public List<UUID> adminIds() {
        return users.findIdsByRole(PlatformRole.ADMIN);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> idsMatching(String query) {
        String q = query == null ? "" : query.strip().toLowerCase(Locale.ROOT);
        if (q.isEmpty()) {
            return Set.of();
        }
        return Set.copyOf(users.idsMatching(q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")));
    }

    @Override
    public List<UUID> activeUserIds() {
        return users.findActiveIds();
    }

    @Override
    @Transactional(readOnly = true)
    public Set<UUID> activeAmong(java.util.Collection<UUID> userIds) {
        return userIds.isEmpty() ? Set.of() : Set.copyOf(users.findActiveIdsAmong(userIds));
    }

    /**
     * Active users whose login starts with, or whose display name contains, the query (ownership invitations,
     * groups). Fewer than 2 characters finds nobody: a one-letter search would list half the campus.
     */
    /**
     * #1629 (SE-1): people {@code me} may find, the exact person first; blocks either way, inactive accounts and hidden
     * 42 logins are left out before the limit, so none of them takes a place.
     */
    public List<UserSummary> search(UUID me, String query, int limit) {
        String q = query == null ? "" : query.strip().toLowerCase(java.util.Locale.ROOT);
        if (q.startsWith("@")) {
            q = q.substring(1);                                              // "@rui" finds rui
        }
        if (q.length() < 2) {
            return List.of();
        }
        String escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        boolean shows = names.platformShows();
        return users.search(escaped, q, shows, me, Math.clamp(limit, 1, 20)).stream().map(u -> summary(u, shows)).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<UserProfile> profileByLogin(String login) {
        boolean shows = names.platformShows();                               // U-15: /u/<Clubroom name>; only a merged account's old name leads on (E37-S04)
        return users.findByHandle(login)
            .map(u -> u.mergedInto() == null ? u : users.findById(u.mergedInto()).orElse(u))      // E37-S04: a merged account's old links lead on
            .map(u -> new UserProfile(u.id(), u.handle(), u.displayName(),
            u.avatarUrl(), u.isActive() ? u.bio() : null, u.createdAt(), u.isActive(), u.label(),
            u.ftLoginVisible(shows) ? u.ftLogin() : null));
    }

    /** Settings › Profile (E24-S01): plain text, up to 500 characters; blank clears it. */
    @Transactional
    public void changeBio(UUID userId, String bio) {
        if (bio != null && bio.strip().length() > 500) {
            throw new InvalidRequestException("BIO_TOO_LONG", "A bio can be up to 500 characters.");
        }
        users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."))
            .changeBio(bio, clock.instant());
    }

    public MeResponse requireMe(UUID userId) {
        return users.findById(userId).map(this::me)
            .orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }

    public MeResponse requireMeByLogin(String login) {
        return users.findLocalByLogin(login).map(this::me)
            .orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }

    /** #1236 RD-5 (AN-3): the "Clubroom has been updated" card was dismissed; again changes nothing. */
    @Transactional
    public void dismissUpdateCard(UUID userId) {
        users.findById(userId).ifPresent(u -> u.dismissUpdateCard(clock.instant()));
    }

    /** RD-5: made before the cut-over and not dismissed; false while no cut-over is set. */
    boolean updateCardDue(User u) {
        // U-321: Home changed when 1.5 first started (not when logins move over, CLUBROOM_CUTOVER_AT): accounts made
        // before that moment, once it has passed (FP-1), until dismissed
        if (releases == null || u.updateCardDismissedAt() != null) {
            return false;
        }
        return releases.firstStarted(CARD_RELEASE)
            .filter(at -> !clock.instant().isBefore(at) && u.createdAt().isBefore(at)).isPresent();
    }

    /** E37-S02: the welcome after an admin-prepared account's first Login with 42 was seen. */
    @Transactional
    public void welcomeSeen(UUID userId) {
        users.findById(userId).ifPresent(User::welcomeSeen);
    }

    @Transactional
    public void recordLogin(UUID userId) {
        users.findById(userId).ifPresent(u -> u.recordLogin(clock.instant()));
    }

    private static UserSummary summary(User u, boolean platformShows) {
        return new UserSummary(u.id(), u.handle(), u.displayName(), u.avatarUrl(), u.label(),
            u.ftLoginVisible(platformShows) ? u.ftLogin() : null, u.status() == pt.vclubroom.identity.domain.UserStatus.DELETED);   // #1226
    }

    private MeResponse me(User u) {
        boolean setupRequired = u.isAdmin() && twoFactor.adminNeedsSetup(u.id());
        boolean soleAdmin = u.isAdmin() && u.isActive() && users.findIdsByRole(PlatformRole.ADMIN).equals(List.of(u.id()));
        return new MeResponse(u.id(), u.handle(), u.displayName(), u.email(), u.avatarUrl(),
            u.provider().name(), u.isAdmin(), setupRequired, u.welcomePending(), u.ftLogin(), u.passwordMustChange(),
            u.isAdmin() ? u.adminSetup() : null, soleAdmin,   // #1720: an admin's own setup, nobody else's
            u.emailConfirmed(), updateCardDue(u), null);
    }
}
