package pt.vclubroom.membership.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PostLoad;
import jakarta.persistence.PostPersist;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.data.domain.Persistable;

/**
 * A club invite link (E07-S05): whoever opens it while it works joins the club at once. It never lasts longer than
 * 30 days, and may have a maximum number of uses. The token is shown once; only its SHA-256 is kept.
 */
@Entity
@Table(name = "invite_links", schema = "membership")
public class InviteLink implements Persistable<UUID> {

    public static final Duration MAX_LIFETIME = Duration.ofDays(30);

    /** What a link's page says about it. */
    public enum State { ACTIVE, EXPIRED, USED_UP, REVOKED }

    @Id
    private UUID id;

    @Column(name = "club_id", nullable = false)
    private UUID clubId;

    @Column(name = "token_hash", nullable = false)
    private String tokenHash;

    @Column(name = "created_by", nullable = false)
    private UUID createdBy;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    @Column(name = "max_uses")
    private Integer maxUses;

    @Column(nullable = false)
    private int uses;

    @Column(name = "revoked_at")
    private Instant revokedAt;

    /** #1486: Clubroom, not the club, turned it off (to be safe). */
    @Column(name = "revoked_by_clubroom", nullable = false)
    private boolean revokedByClubroom;

    @Transient
    private boolean isNew = true;

    protected InviteLink() {
    }

    public static InviteLink create(UUID clubId, UUID createdBy, String rawToken, Duration lifetime, Integer maxUses, Instant now) {
        if (lifetime.isNegative() || lifetime.isZero() || lifetime.compareTo(MAX_LIFETIME) > 0) {
            throw new IllegalArgumentException("lifetime");
        }
        InviteLink link = new InviteLink();
        link.id = UUID.randomUUID();
        link.clubId = clubId;
        link.tokenHash = hash(rawToken);
        link.createdBy = createdBy;
        link.createdAt = now;
        link.expiresAt = now.plus(lifetime);
        link.maxUses = maxUses;
        return link;
    }

    public static String hash(String rawToken) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(rawToken.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public State stateAt(Instant now) {
        if (revokedAt != null) {
            return State.REVOKED;
        }
        if (!expiresAt.isAfter(now)) {
            return State.EXPIRED;
        }
        if (maxUses != null && uses >= maxUses) {
            return State.USED_UP;
        }
        return State.ACTIVE;
    }

    public void countUse() {
        uses++;
    }

    public void revoke(Instant now) {
        if (revokedAt == null) {
            revokedAt = now;
        }
    }

    @Override
    public UUID getId() { return id; }

    @Override
    public boolean isNew() { return isNew; }

    @PostLoad
    @PostPersist
    void markNotNew() { isNew = false; }

    public UUID id() { return id; }
    public UUID clubId() { return clubId; }
    public UUID createdBy() { return createdBy; }
    public Instant createdAt() { return createdAt; }
    public Instant expiresAt() { return expiresAt; }
    public Integer maxUses() { return maxUses; }
    public int uses() { return uses; }
    public Instant revokedAt() { return revokedAt; }

    /** #1486: when Clubroom turned it off to be safe, or null (the club's own people turned it off, or nobody did). */
    public Instant turnedOffByClubroomAt() { return revokedByClubroom ? revokedAt : null; }
}
