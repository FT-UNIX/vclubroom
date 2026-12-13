package pt.vclubroom.membership.persistence;

import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import pt.vclubroom.membership.domain.InviteLink;

public interface InviteLinkRepository extends JpaRepository<InviteLink, UUID> {

    Optional<InviteLink> findByTokenHash(String tokenHash);

    /** Locked while someone joins through it, so a use limit can't be passed by people joining at once. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select l from InviteLink l where l.tokenHash = :hash")
    Optional<InviteLink> findByTokenHashForUpdate(@Param("hash") String hash);

    /**
     * Newest first: working links, and expired, used-up or revoked ones for 30 days after (#376: revoked too, with their
     * use count), so the club sees what happened.
     */
    @Query("""
        select l from InviteLink l where l.clubId = :clubId
          and ((l.revokedAt is null and l.expiresAt > :since) or l.revokedAt > :since)
        order by l.createdAt desc""")
    List<InviteLink> findListed(@Param("clubId") UUID clubId, @Param("since") Instant since);

    @Query("""
        select count(l) from InviteLink l where l.clubId = :clubId and l.revokedAt is null and l.expiresAt > :now
        and (l.maxUses is null or l.uses < l.maxUses)""")
    int countActive(@Param("clubId") UUID clubId, @Param("now") Instant now);

    /** #1206 (R6D-2): an archival turns off the club's links; a restore or revival doesn't bring them back. */
    @Modifying
    @Query("update InviteLink l set l.revokedAt = :now where l.clubId = :clubId and l.revokedAt is null and l.createdAt <= :before")
    int revokeAll(@Param("clubId") UUID clubId, @Param("before") Instant before, @Param("now") Instant now);

    /** Someone who left and comes back through the same link: the latest time they joined. */
    @Modifying
    @Query(value = """
        insert into membership.invite_link_uses (link_id, user_id, joined_at) values (:link, :user, :at)
        on conflict (link_id, user_id) do update set joined_at = excluded.joined_at""", nativeQuery = true)
    void recordUse(@Param("link") UUID linkId, @Param("user") UUID userId, @Param("at") Instant at);
}
