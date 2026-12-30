package pt.vclubroom.identity.application;

import static io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED;

import io.swagger.v3.oas.annotations.media.Schema;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import pt.vclubroom.audit.api.AuditTrail;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.domain.UserStatus;
import pt.vclubroom.identity.events.AccountMerged;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.merge.AccountMergeStep;
import pt.vclubroom.shared.merge.MergeCount;

/**
 * E37-S04: an admin merges a duplicate account ("merge in") into the one the person keeps. Every module moves its rows
 * (AccountMergeStep) in one transaction; the dry run is the same code, rolled back, so what it says is what happens.
 * The merged-in account is closed: its login stays reserved and leads to the account that stays, its sign-in methods
 * move over where the account that stays has none, and a suspension carries over. It can't be undone.
 */
@Service
public class AccountMergeService {

    /**
     * One account as the side-by-side screen shows it; {@code owns} is what it would bring if merged into the other.
     * #430: named {@code MergeSide} in the API document, with what's always there required; only the picture, the email
     * and the 42 login can be missing.
     */
    @Schema(name = "MergeSide")
    public record Side(@Schema(requiredMode = REQUIRED) UUID id, @Schema(requiredMode = REQUIRED) String login,
                       @Schema(requiredMode = REQUIRED) String handle, @Schema(requiredMode = REQUIRED) String displayName,
                       @Schema(types = {"string", "null"}) String avatarUrl, @Schema(types = {"string", "null"}) String email,
                       @Schema(types = {"string", "null"}) String fortyTwoLogin,
                       @Schema(requiredMode = REQUIRED) boolean password, @Schema(requiredMode = REQUIRED) boolean twoFactor,
                       @Schema(requiredMode = REQUIRED) String role, @Schema(requiredMode = REQUIRED) String status,
                       @Schema(requiredMode = REQUIRED) List<MergeCount> owns) { }

    /**
     * The dry run: both sides, what moves, and why it can't go ahead ({@code blockers}, empty when it can). #430: named
     * {@code MergePreview} in the API document, every field required.
     */
    @Schema(name = "MergePreview")
    public record Preview(@Schema(requiredMode = REQUIRED) Side keep, @Schema(requiredMode = REQUIRED) Side mergeIn,
                          @Schema(requiredMode = REQUIRED) List<MergeCount> moves,
                          @Schema(requiredMode = REQUIRED) List<String> blockers) { }

    private final UserRepository users;
    private final List<AccountMergeStep> steps;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final SessionRevocationService sessions;
    private final AuditTrail audit;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    AccountMergeService(UserRepository users, List<AccountMergeStep> steps, JdbcTemplate jdbc, PlatformTransactionManager tm,
                        SessionRevocationService sessions, AuditTrail audit, ApplicationEventPublisher events, Clock clock) {
        this.users = users;
        this.steps = steps;
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(tm);
        this.sessions = sessions;
        this.audit = audit;
        this.events = events;
        this.clock = clock;
    }

    public Preview preview(UUID actorId, UUID keepId, UUID mergeInId) {
        User keep = find(keepId);
        User mergeIn = find(mergeInId);
        List<String> blockers = blockers(actorId, keep, mergeIn);
        if (blockers.contains("SAME_ACCOUNT")) {
            return new Preview(side(keep, List.of()), side(mergeIn, List.of()), List.of(), blockers);
        }
        List<MergeCount> moves = dryRun(mergeInId, keepId);
        List<MergeCount> keepOwns = dryRun(keepId, mergeInId);
        return new Preview(side(keep, keepOwns), side(mergeIn, moves), withAccountLines(keep, mergeIn, moves), blockers);
    }

    /**
     * Merges {@code mergeInId} into {@code keepId}. {@code confirmLogin} must be the kept account's Clubroom name (handle), typed;
     * {@code reason} goes in the audit log.
     */
    public List<MergeCount> merge(UUID actorId, UUID keepId, UUID mergeInId, String confirmLogin, String reason) {
        String why = pt.vclubroom.shared.error.AuditReasons.require(reason);         // F384-7: 500 at most
        List<MergeCount> result = transactions.execute(status -> {
            User keep = find(keepId);
            User mergeIn = find(mergeInId);
            List<String> blockers = blockers(actorId, keep, mergeIn);
            if (!blockers.isEmpty()) {
                throw new BusinessRuleException(blockers.get(0), message(blockers.get(0)));
            }
            if (confirmLogin == null || !confirmLogin.strip().replaceFirst("^@", "").equalsIgnoreCase(keep.handle())) {   // U-15: the Clubroom name
                throw new InvalidRequestException("CONFIRMATION_MISMATCH", "Type " + keep.handle() + " to confirm.");
            }
            List<MergeCount> moves = withAccountLines(keep, mergeIn, runSteps(mergeInId, keepId));
            closeAndCarryOver(keep, mergeIn);
            Map<String, Object> details = new LinkedHashMap<>();
            details.put("reason", why);
            details.put("mergedLogin", mergeIn.login());
            details.put("mergedId", mergeInId.toString());
            moves.stream().filter(c -> c.count() > 0).forEach(c -> details.put(c.key(), c.count()));
            audit.record(actorId, "ACCOUNT_MERGED", "USER", keepId.toString(), keep.login(), details);
            events.publishEvent(new AccountMerged(keepId, keep.login(), mergeInId, mergeIn.login(),
                mergeIn.email() != null && !mergeIn.email().equalsIgnoreCase(String.valueOf(keep.email())), clock.instant()));
            return moves;
        });
        sessions.revokeAll(mergeInId);
        if (result.stream().anyMatch(c -> c.key().equals("SUSPENSION") && c.count() > 0)) {
            sessions.revokeAll(keepId);
        }
        return result;
    }

    private List<MergeCount> dryRun(UUID from, UUID into) {
        return transactions.execute(status -> {
            status.setRollbackOnly();
            List<MergeCount> moves = runSteps(from, into);
            return moves;
        });
    }

    private List<MergeCount> runSteps(UUID from, UUID into) {
        List<MergeCount> all = new ArrayList<>();
        for (AccountMergeStep step : steps) {
            all.addAll(step.merge(from, into));
        }
        return all;
    }

    /** What the users rows themselves bring: sign-in methods, a suspension, links to the old login. */
    private List<MergeCount> withAccountLines(User keep, User mergeIn, List<MergeCount> moves) {
        List<MergeCount> all = new ArrayList<>(moves);
        if (keep.ftId() == null && mergeIn.ftId() != null) {
            all.add(new MergeCount("SIGN_IN_42", 1, List.of(mergeIn.ftLogin())));
        }
        if (keep.passwordHash() == null && mergeIn.passwordHash() != null) {
            all.add(MergeCount.of("SIGN_IN_PASSWORD", 1));
        }
        if (keep.isActive() && mergeIn.status() == UserStatus.DISABLED) {
            all.add(MergeCount.of("SUSPENSION", 1));
        }
        all.add(new MergeCount("OLD_LINKS", 1, List.of(mergeIn.handle(), keep.handle())));
        return all;
    }

    private void closeAndCarryOver(User keep, User mergeIn) {
        Timestamp now = Timestamp.from(clock.instant());
        boolean ftMoves = keep.ftId() == null && mergeIn.ftId() != null;
        boolean passwordMoves = keep.passwordHash() == null && mergeIn.passwordHash() != null;
        boolean expectationMoves = keep.ftId() == null && keep.expectedFtLogin() == null && !ftMoves && mergeIn.expectedFtLogin() != null;
        Map<String, Object> ft = jdbc.queryForMap("""
            select ft_id, ft_login, ft_active, ft_pool_year, ft_pool_month, ft_alumni, ft_staff, ft_campus_id, ft_avatar_url from identity.users where id = ?""",
            mergeIn.id());
        jdbc.update("""
            update identity.users set merged_into = ?, merged_at = ?, status = 'DISABLED', ft_id = null, ft_login = null, ft_avatar_url = null,
                password_hash = null, expected_ft_login = null, welcome_pending = false, password_must_change = false,
                updated_at = ?, version = version + 1
            where id = ?""", keep.id(), now, now, mergeIn.id());
        if (ftMoves) {
            jdbc.update("""
                update identity.users set ft_id = ?, ft_login = ?, ft_active = ?, ft_pool_year = ?, ft_pool_month = ?,
                    ft_alumni = ?, ft_staff = ?, ft_campus_id = ?, expected_ft_login = null, ft_avatar_url = ?,
                    avatar_url = case when coalesce(avatar_source, 'FORTY_TWO') = 'FORTY_TWO' then ? else avatar_url end
                where id = ?""",                                                 // E42-S01: the 42 picture comes along
                ft.get("ft_id"), ft.get("ft_login"), ft.get("ft_active"), ft.get("ft_pool_year"), ft.get("ft_pool_month"),
                ft.get("ft_alumni"), ft.get("ft_staff"), ft.get("ft_campus_id"), ft.get("ft_avatar_url"), ft.get("ft_avatar_url"), keep.id());
        }
        if (passwordMoves) {
            jdbc.update("update identity.users set password_hash = ?, password_must_change = false where id = ?",
                mergeIn.passwordHash(), keep.id());
        }
        if (expectationMoves) {
            jdbc.update("update identity.users set expected_ft_login = ? where id = ?", mergeIn.expectedFtLogin(), keep.id());
        }
        if (keep.isActive() && mergeIn.status() == UserStatus.DISABLED) {
            jdbc.update("update identity.users set status = 'DISABLED' where id = ?", keep.id());
        }
        jdbc.update("update identity.users set merged_into = ? where merged_into = ?", keep.id(), mergeIn.id());
        jdbc.update("update identity.users set updated_at = ?, version = version + 1 where id = ?", now, keep.id());
    }

    private List<String> blockers(UUID actorId, User keep, User mergeIn) {
        List<String> blockers = new ArrayList<>();
        if (keep.id().equals(mergeIn.id())) {
            blockers.add("SAME_ACCOUNT");
            return blockers;
        }
        if (keep.mergedInto() != null || mergeIn.mergedInto() != null) {
            blockers.add("ALREADY_MERGED");
        }
        if (!keep.isActive() && keep.mergedInto() == null) {
            blockers.add("KEEP_NOT_ACTIVE");
        }
        if (keep.status() == UserStatus.DELETED || mergeIn.status() == UserStatus.DELETED) {
            blockers.add("ACCOUNT_DELETED");                                // #1226
        }
        if (mergeIn.isAdmin()) {
            blockers.add("MERGE_IN_ADMIN");
        }
        if (keep.id().equals(actorId)) {        // #1458: nobody merges an account into their own
            blockers.add("MERGE_OWN_ACCOUNT");
        } else if (keep.isAdmin()) {             // #1525, #1458: a merge would get around the admin guards (LAST_ADMIN when it
            blockers.add("MERGE_INTO_ADMIN");    // disables, a password another admin knows when it copies one): never
        }
        if (keep.ftId() != null && mergeIn.ftId() != null && !keep.ftId().equals(mergeIn.ftId())) {
            blockers.add("DIFFERENT_42");
        }
        return blockers;
    }

    static String message(String blocker) {
        return switch (blocker) {
            case "SAME_ACCOUNT" -> "Pick another account to merge in.";
            case "ALREADY_MERGED" -> "One of these accounts was already merged.";
            case "KEEP_NOT_ACTIVE" -> "The account to keep is disabled: enable it first.";
            case "MERGE_IN_ADMIN" -> "Remove admin rights from the account to merge in first.";
            case "MERGE_INTO_ADMIN" -> "Login methods can't move into an admin account. Close the duplicate account instead.";
            case "MERGE_OWN_ACCOUNT" -> "You can't merge an account into your own.";
            case "ACCOUNT_DELETED" -> "One of these accounts was deleted.";
            case "DIFFERENT_42" -> "Both accounts are linked to different 42 logins, so they're probably different people. Merging isn't possible.";
            default -> "This merge isn't possible.";
        };
    }

    private Side side(User u, List<MergeCount> owns) {
        boolean twoFactor = jdbc.queryForObject("select count(*) from identity.two_factor where user_id = ? and confirmed_at is not null",
            Integer.class, u.id()) > 0;
        return new Side(u.id(), u.login(), u.handle(), u.displayName(), u.avatarUrl(), u.email(), u.ftLogin(), u.passwordHash() != null,
            twoFactor, u.platformRole().name(), u.mergedInto() != null ? "MERGED" : u.status().name(), owns);
    }

    private User find(UUID id) {
        return users.findById(id).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }
}
