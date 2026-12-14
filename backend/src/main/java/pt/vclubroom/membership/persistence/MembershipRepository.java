package pt.vclubroom.membership.persistence;

import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import pt.vclubroom.membership.domain.Membership;

public interface MembershipRepository extends JpaRepository<Membership, UUID> {

    @Query("""
           select m from Membership m
           where m.clubId = :clubId and m.userId = :userId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    Optional<Membership> findActive(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    @Query("""
           select count(m) > 0 from Membership m
           where m.clubId = :clubId and m.userId = :userId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    boolean existsActive(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    /** Their memberships of the club, the latest first (#376: an invite link doesn't undo a removal). */
    @Query("""
           select m.status from Membership m where m.clubId = :clubId and m.userId = :userId order by m.joinedAt desc
           """)
    List<pt.vclubroom.membership.domain.MembershipStatus> findStatusesLatestFirst(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    /** #1519 (JR-1): their latest membership of the club, whatever its status (active, left or removed). */
    @Query("""
           select m from Membership m where m.clubId = :clubId and m.userId = :userId
           order by m.joinedAt desc limit 1
           """)
    java.util.Optional<pt.vclubroom.membership.domain.Membership> findLatest(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    /**
     * #376, #1519: whether their latest membership of the club ended in a removal for moderation (CF-2). There's no ban
     * (#1142 adds club blocks), so this is the guard: an invite link can't bring them back, and Join in an OPEN club
     * asks instead of admitting.
     */
    default boolean removedLast(UUID clubId, UUID userId) {
        // #1519 (CF-2): only a removal for moderation bars the way back; a plain one joins again per the club's rules
        return findLatest(clubId, userId).filter(pt.vclubroom.membership.domain.Membership::removedForModeration).isPresent();
    }

    @Query("""
           select m from Membership m join m.roleIds r
           where m.clubId = :clubId and r = :roleId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    List<Membership> findActiveWithRole(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

    /** #525 (U-299 A): every role each active holder of a role holds, as (userId, roleId) pairs, in one query. */
    @Query("""
           select m.userId, held from Membership m join m.roleIds r join m.roleIds held
           where m.clubId = :clubId and r = :roleId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    List<Object[]> findRolesOfHolders(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

    @Query("""
           select count(m) from Membership m join m.roleIds r
           where m.clubId = :clubId and r = :roleId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    long countActiveWithRole(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

    /** #1253: whether an admin disabled the account (membership.disabled_accounts, kept from identity's events). */
    @Query(value = "select exists (select 1 from membership.disabled_accounts where user_id = :userId)", nativeQuery = true)
    boolean isDisabled(@Param("userId") UUID userId);

    /** #1253 (R9H-1): as countActiveWithRole, leaving out disabled accounts: the last-owner guard's count. */
    @Query(value = """
           select count(*) from membership.memberships m
           join membership.membership_roles mr on mr.membership_id = m.id and mr.role_id = :roleId
           where m.club_id = :clubId and m.status = 'ACTIVE'
             and m.user_id not in (select user_id from membership.disabled_accounts)""", nativeQuery = true)
    long countEnabledActiveWithRole(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

    /** #1253 (OW-1): who holds the role, leaving out disabled accounts: the club page's owners. */
    @Query(value = """
           select m.user_id from membership.memberships m
           join membership.membership_roles mr on mr.membership_id = m.id and mr.role_id = :roleId
           where m.club_id = :clubId and m.status = 'ACTIVE'
             and m.user_id not in (select user_id from membership.disabled_accounts)""", nativeQuery = true)
    List<UUID> findEnabledActiveUserIdsWithRole(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

    @Query("""
           select count(m) from Membership m
           where m.clubId = :clubId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    long countActive(@Param("clubId") UUID clubId);

    @Query("""
           select m.userId from Membership m
           where m.clubId = :clubId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    Set<UUID> findActiveUserIds(@Param("clubId") UUID clubId);

    @Query("""
           select m.clubId from Membership m
           where m.userId = :userId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    Set<UUID> findActiveClubIds(@Param("userId") UUID userId);

    @Query("""
           select m from Membership m
           where m.userId = :userId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    List<Membership> findActiveOfUser(@Param("userId") UUID userId);

    @Query("""
           select m from Membership m
           where m.clubId = :clubId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           order by m.joinedAt
           """)
    Page<Membership> findActiveByClub(@Param("clubId") UUID clubId, Pageable pageable);

    /** Every active member with their role IDs in one query (the member list filters and pages in memory). */
    @Query("""
           select distinct m from Membership m left join fetch m.roleIds
           where m.clubId = :clubId and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    List<Membership> findAllActiveWithRoles(@Param("clubId") UUID clubId);
}
