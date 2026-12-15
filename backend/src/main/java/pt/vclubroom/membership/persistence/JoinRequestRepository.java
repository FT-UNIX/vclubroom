package pt.vclubroom.membership.persistence;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import pt.vclubroom.membership.domain.JoinRequest;
import pt.vclubroom.membership.domain.JoinRequestStatus;

public interface JoinRequestRepository extends JpaRepository<JoinRequest, UUID> {

    @Query("""
           select count(r) > 0 from JoinRequest r
           where r.clubId = :clubId and r.userId = :userId
             and r.status = pt.vclubroom.membership.domain.JoinRequestStatus.PENDING
           """)
    boolean existsPending(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    @Query("""
           select r from JoinRequest r
           where r.clubId = :clubId and r.userId = :userId
             and r.status = pt.vclubroom.membership.domain.JoinRequestStatus.PENDING
           """)
    Optional<JoinRequest> findPending(@Param("clubId") UUID clubId, @Param("userId") UUID userId);

    /** #1519: someone's latest request to a club, whatever became of it (the cooldown after a rejection). */
    Optional<JoinRequest> findFirstByClubIdAndUserIdOrderByCreatedAtDesc(UUID clubId, UUID userId);

    /** A club's queue, oldest first (first come, first served). */
    List<JoinRequest> findByClubIdAndStatusOrderByCreatedAtAsc(UUID clubId, JoinRequestStatus status);

    /** #1369: someone's own requests, newest first. */
    List<JoinRequest> findByUserIdAndStatusOrderByCreatedAtDesc(UUID userId, JoinRequestStatus status);

    default List<JoinRequest> findAllPending(UUID clubId) {
        return findByClubIdAndStatusOrderByCreatedAtAsc(clubId, JoinRequestStatus.PENDING);
    }

    /** R-10: archiving a club closes its open requests, in one statement (decidedBy null: a system decision). */
    @Modifying
    @Query("""
           update JoinRequest r
           set r.status = pt.vclubroom.membership.domain.JoinRequestStatus.CANCELLED, r.decidedAt = :now,
               r.version = r.version + 1
           where r.clubId = :clubId and r.status = pt.vclubroom.membership.domain.JoinRequestStatus.PENDING
             and r.createdAt <= :before
           """)
    int cancelAllPending(@Param("clubId") UUID clubId, @Param("before") Instant before, @Param("now") Instant now);

    /** #1206 (R6D-7): who is waiting, so an archival can tell them their request closed. */
    @Query("select r.userId from JoinRequest r where r.clubId = :clubId and r.status = pt.vclubroom.membership.domain.JoinRequestStatus.PENDING"
        + " and r.createdAt <= :before")
    java.util.List<UUID> pendingRequesters(@Param("clubId") UUID clubId, @Param("before") Instant before);
}
