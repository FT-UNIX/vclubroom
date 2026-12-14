package pt.vclubroom.club.spi;

import java.util.UUID;

import pt.vclubroom.shared.security.Actor;

/**
 * Dependency inversion: the club module needs to know whether someone may manage a club's settings,
 * but permissions live in the membership module, which itself depends on club.
 * Membership implements this interface; club never references membership.
 */
public interface ClubManagementGuard {

    boolean canManageSettings(UUID clubId, Actor actor);

    /** #1393: owners archive and restore their own club. */
    boolean isOwner(UUID clubId, UUID userId);

    /** #1142: whether the club's moderators blocked this person (they can't revive it either). */
    boolean isBlocked(UUID clubId, UUID userId);

    /**
     * As isBlocked, holding the club's ownership lock until the caller's transaction ends, so a block can't land
     * between this answer and what the caller does with it. Needs a transaction.
     */
    boolean isBlockedLocked(UUID clubId, UUID userId);

    /** #1142: who among these people is blocked from the club. */
    java.util.Set<UUID> blockedAmong(UUID clubId, java.util.Collection<UUID> userIds);
}