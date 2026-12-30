package pt.vclubroom.identity.application;

import java.time.Clock;
import java.time.Instant;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.events.UserProfileSynced;
import pt.vclubroom.identity.events.UserRegistered;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.ConflictException;

/** Creates the user at the first Login with 42 and refreshes the 42 snapshot at every later login. */
@Service
public class UserProvisioningService {

    private final UserRepository users;
    private final ApplicationEventPublisher events;
    private final IdentityProperties properties;
    private final Clock clock;
    private final ClubroomNameService names;
    private final pt.vclubroom.audit.api.AuditTrail audit;
    private final long homeCampusId;
    private final org.springframework.transaction.support.TransactionTemplate tx;
    private final AccountDeletionService deletions;

    public UserProvisioningService(UserRepository users, ApplicationEventPublisher events,
                                   IdentityProperties properties, Clock clock, ClubroomNameService names,
                                   pt.vclubroom.audit.api.AuditTrail audit,
                                   org.springframework.transaction.PlatformTransactionManager transactions,
                                   @org.springframework.beans.factory.annotation.Value("${app.forty-two.home-campus-id:"
                                       + pt.vclubroom.identity.domain.FortyTwoProfile.LISBOA_CAMPUS_ID + "}") long homeCampusId,
                                   AccountDeletionService deletions) {
        this.deletions = deletions;
        this.audit = audit;
        this.tx = new org.springframework.transaction.support.TransactionTemplate(transactions);
        this.homeCampusId = homeCampusId;
        this.users = users;
        this.events = events;
        this.properties = properties;
        this.clock = clock;
        this.names = names;
    }

    /**
     * The code review on #1172: two first logins at once can both find a name free and both insert it; the second
     * insert breaks the unique index. It's retried once in a new transaction, which sees the first and picks again,
     * so a first login never ends in a 500.
     */
    public ProvisionedUser provisionFromFortyTwo(FortyTwoProfile profile) {
        try {
            return tx.execute(s -> provisionOnce(profile));
        } catch (org.springframework.dao.DataIntegrityViolationException raced) {
            return tx.execute(s -> provisionOnce(profile));
        }
    }

    private ProvisionedUser provisionOnce(FortyTwoProfile profile) {
        Instant now = clock.instant();
        boolean home = profile.atHome(homeCampusId);
        boolean known = profile.campusId() != null;                          // F401-1: no primary campus from 42
        String ftLogin = profile.login();
        profile = profile.forCampus(homeCampusId);                           // #1323: staff and alumni at home only
        User user = users.findByFtId(profile.ftId()).orElse(null);

        if (user == null) {
            User prepared = users.findPreparedFor(profile.login()).orElse(null);
            if (prepared != null) {                                         // E37-S02: an admin set this account up
                prepared.linkPrepared(profile, now);
                names.fortyTwoLinked(prepared, true);                          // #1172: a 42 login always wins
                if (prepared.dropUnusedTemporaryPassword(now)) {                // the admin-set password goes unused
                    audit.record(prepared.id(), "TEMPORARY_PASSWORD_REMOVED", "USER", prepared.id().toString(), prepared.login(),
                        java.util.Map.of("reason", "First login with 42; the admin-set temporary password was never used."));
                }
                prepared.recordLogin(now);
                users.save(prepared);
                events.publishEvent(new pt.vclubroom.identity.events.SignInMethodChanged(prepared.id(), "FORTY_TWO_LINKED", profile.login(), now));
                events.publishEvent(new UserProfileSynced(prepared.id(), profile.login(), profile.poolYear(),
                    profile.poolMonth(), profile.campusNames(), profile.cursusSlugs(), profile.alumni(), home, now));
                return new ProvisionedUser(prepared.id(), prepared.login(), prepared.isAdmin(), prepared.isActive());
            }
            if (users.existsByLoginIgnoreCase(profile.login())) {           // BR-23
                throw new ConflictException("LOGIN_TAKEN",
                    "A local account already uses the login " + profile.login() + ". Contact an admin.");
            }
            var erased = deletions.erased(profile.ftId());                  // #1226: the same 42 account, deleted
            if (erased.filter(AccountDeletionService.Erased::wasDisabled).isPresent()) {   // U-205 A: nothing is stored
                throw new pt.vclubroom.shared.error.ForbiddenException("ERASED_WHILE_DISABLED", "This account was disabled.");
            }
            boolean bootstrapAdmin = properties.bootstrapLoginSet().contains(profile.login().toLowerCase());
            user = User.registerFromFortyTwo(profile, now, bootstrapAdmin);
            names.nameNewAccount(user);                                  // U-15: while logins are hidden, a made-up name
            User created = user;
            erased.ifPresent(e -> deletions.giveNameBack(created, e));     // U-206 A: their name, while it's reserved
            events.publishEvent(new UserRegistered(user.id(), user.login(), user.provider().name(), now));
        } else {
            user.syncFromFortyTwo(profile, now, known);
        }
        if (!known) {
            audit.record(user.id(), "FORTY_TWO_NO_PRIMARY_CAMPUS", "USER", user.id().toString(), user.login(),
                java.util.Map.of("summary", "42 sent no primary campus for @" + ftLogin + "; kept their groups and labels."));
        }
        user.recordLogin(now);
        users.save(user);

        events.publishEvent(new UserProfileSynced(user.id(), profile.login(), profile.poolYear(),
            profile.poolMonth(), profile.campusNames(), profile.cursusSlugs(), profile.alumni(), home, now, known));

        return new ProvisionedUser(user.id(), user.login(), user.isAdmin(), user.isActive());
    }
}
