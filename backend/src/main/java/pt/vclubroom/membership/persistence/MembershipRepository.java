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

    @Query("""
           select m from Membership m join m.roleIds r
           where m.clubId = :clubId and r = :roleId
             and m.status = pt.vclubroom.membership.domain.MembershipStatus.ACTIVE
           """)
    List<Membership> findActiveWithRole(@Param("clubId") UUID clubId, @Param("roleId") UUID roleId);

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
