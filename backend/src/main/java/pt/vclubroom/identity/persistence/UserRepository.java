package pt.vclubroom.identity.persistence;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;

public interface UserRepository extends JpaRepository<User, UUID> {

    Optional<User> findByFtId(Long ftId);

    boolean existsByLoginIgnoreCase(String login);

    /** E37-S02: an account prepared for this 42 login, not linked yet. */
    @Query("select u from User u where lower(u.expectedFtLogin) = lower(:login) and u.ftId is null")
    Optional<User> findPreparedFor(@Param("login") String login);

    boolean existsByFtLoginIgnoreCase(String ftLogin);

    List<User> findByEmailIgnoreCase(String email);

    Optional<User> findByLoginIgnoreCase(String login);

    /** U-15: by Clubroom name. */
    @Query("select u from User u where lower(u.handle) = lower(:handle)")
    Optional<User> findByHandle(@Param("handle") String handle);

    /** U-15: someone else already goes by this name, or signs in with it. */
    @Query("select count(u) > 0 from User u where (lower(u.handle) = lower(:name) or lower(u.login) = lower(:name)) and u.id <> :self")
    boolean existsOtherWithHandleOrLogin(@Param("name") String name, @Param("self") UUID self);

    /** U-15: someone else's 42 login (hidden or not): never anyone's Clubroom name. */
    @Query("select count(u) > 0 from User u where lower(u.ftLogin) = lower(:name) and u.id <> :self")
    boolean existsOtherWithFtLogin(@Param("name") String name, @Param("self") UUID self);

    @Query("select u from User u where u.ftLogin is not null")
    List<User> findLinked();

    @Query("select u from User u where u.ftLogin is not null and lower(u.handle) = lower(u.ftLogin)")
    List<User> findLinkedWithHandleEqualToFtLogin();

    /** Accounts that can log in with a password (E37-S01: 42 accounts too, once they set one). */
    @Query("select u from User u where (lower(u.login) = lower(:login) or lower(u.handle) = lower(:login)) and u.passwordHash is not null")
    Optional<User> findLocalByLogin(@Param("login") String login);

    List<User> findByIdIn(Collection<UUID> ids);

    /** #1338: whether any account has this platform role (any status). */
    boolean existsByPlatformRole(PlatformRole role);

    /** #1525 (AC-10): how many accounts have the role and the status, e.g. the active admins. */
    long countByPlatformRoleAndStatus(PlatformRole role, pt.vclubroom.identity.domain.UserStatus status);

    @Query("select u.id from User u where u.platformRole = :role and u.status = pt.vclubroom.identity.domain.UserStatus.ACTIVE")
    List<UUID> findIdsByRole(@Param("role") PlatformRole role);

    /**
     * #1525: the active admins, locked until the transaction ends, so two admins taking each other's rights at once
     * can't both succeed and leave none.
     */
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("select u from User u where u.platformRole = pt.vclubroom.identity.api.PlatformRole.ADMIN"
        + " and u.status = pt.vclubroom.identity.domain.UserStatus.ACTIVE order by u.id")
    List<User> lockActiveAdmins();

    @Query("select u.id from User u where u.status = pt.vclubroom.identity.domain.UserStatus.ACTIVE")
    List<UUID> findActiveIds();

    /** #1338 (AE-2): another account whose confirmed address this is (compared without case). */
    @Query("select u.id from User u where lower(u.email) = lower(:email) and u.id <> :me and u.emailConfirmedAt is not null")
    List<UUID> findOthersWithConfirmedEmail(@Param("email") String email, @Param("me") UUID me);

    @Query("select u.id from User u where u.id in :ids and u.status = pt.vclubroom.identity.domain.UserStatus.ACTIVE")
    List<UUID> findActiveIdsAmong(@Param("ids") java.util.Collection<UUID> ids);

    /**
     * #1629 (SE-1): people search, ranked so the exact person comes first: the exact Clubroom name or shown 42 login, then
     * a name that starts with it, then a display name with a word that starts with it, then a display name containing
     * it; ties by name. Active accounts only, a 42 login only where it's shown, and nobody blocked either way, all
     * before the limit. q is lowercase with %, _ and \ escaped.
     */
    @Query(value = """
           select u.* from identity.users u
           where u.status = 'ACTIVE'
             and not exists (select 1 from identity.blocks b
                             where (b.blocker_id = :me and b.blocked_id = u.id) or (b.blocker_id = u.id and b.blocked_id = :me))
             and (lower(u.handle) like :q || '%' escape '\\'
                  or lower(u.display_name) like '%' || :q || '%' escape '\\'
                  or (lower(u.ft_login) like :q || '%' escape '\\'
                      and (u.ft_login_override = 'SHOWN' or (u.ft_login_override is null and (:shown or u.show_ft_login)))))
           order by case
                      when lower(u.handle) = :exact then 0
                      when lower(u.ft_login) = :exact
                           and (u.ft_login_override = 'SHOWN' or (u.ft_login_override is null and (:shown or u.show_ft_login))) then 0
                      when lower(u.handle) like :q || '%' escape '\\' then 1
                      when lower(u.display_name) like :q || '%' escape '\\'
                           or lower(u.display_name) like '% ' || :q || '%' escape '\\' then 2
                      else 3
                    end, lower(u.handle)
           limit :limit
           """, nativeQuery = true)
    List<User> search(@Param("q") String escaped, @Param("exact") String exact, @Param("shown") boolean platformShows,
                      @Param("me") UUID me, @Param("limit") int limit);

    /** E42-S07: ids whose handle or display name contains q (already lowercase, with %, _ and \\ escaped). */
    @Query("""
           select u.id from User u
           where lower(u.handle) like concat('%', :q, '%') escape '\\' or lower(u.displayName) like concat('%', :q, '%') escape '\\'
           """)
    List<UUID> idsMatching(@Param("q") String query);

    /** The admin list: every account, whatever its status; an empty query lists them all. Email too (E34-S06). */
    @Query("""
           select u from User u
           where :q = '' or lower(u.login) like lower(concat(:q, '%')) or lower(u.handle) like lower(concat(:q, '%'))
              or lower(u.displayName) like lower(concat('%', :q, '%'))
              or lower(u.email) like lower(concat('%', :q, '%'))
           """)
    Page<User> searchAll(@Param("q") String query, Pageable pageable);
}
