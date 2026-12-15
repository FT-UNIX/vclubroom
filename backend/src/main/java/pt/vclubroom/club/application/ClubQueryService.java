package pt.vclubroom.club.application;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.domain.Club;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.PageResponse;

/** Read side of the club module. */
@Service
@Transactional(readOnly = true)
public class ClubQueryService {

    private final ClubRepository clubs;
    private final ClubDetailsAssembler assembler;
    private final pt.vclubroom.club.spi.ClubOwnerDirectory owners;

    private final pt.vclubroom.club.spi.ClubManagementGuard guard;

    public ClubQueryService(ClubRepository clubs, ClubDetailsAssembler assembler, pt.vclubroom.club.spi.ClubOwnerDirectory owners,
                            pt.vclubroom.club.spi.ClubManagementGuard guard) {
        this.guard = guard;
        this.owners = owners;
        this.clubs = clubs;
        this.assembler = assembler;
    }

    /** By UUID or slug. A club the actor may not see answers exactly like a missing one (BR-03: hide, don't reveal). */
    public ClubDetails get(Actor actor, String idOrSlug) {
        Club club = parseUuid(idOrSlug)
            .map(clubs::findWithErasById)
            .orElseGet(() -> clubs.findWithErasBySlug(idOrSlug)
                .or(() -> clubs.findIdByAlias(idOrSlug).flatMap(clubs::findWithErasById)))      // an old address (E04-S05)
            .filter(c -> c.isVisibleTo(actor.userId(), actor.admin()))
            .orElseThrow(() -> new NotFoundException("CLUB_NOT_FOUND", "This club isn't available."));
        return assembler.toDetails(club).withBlocked(guard.isBlocked(club.id(), actor.userId()));
    }

    /** The actor's own requests that are still waiting or were rejected (with the reason), newest first. */
    public List<ClubDetails> myRequests(Actor actor) {
        return clubs.findByFounderIdAndStatusInOrderByCreatedAtDesc(actor.userId(),
                List.of(ClubStatus.PENDING_APPROVAL, ClubStatus.REJECTED))
            .stream().map(assembler::toDetails).toList();
    }

    /** Admin lists, oldest first (the approval queue is first come, first served). */
    /**
     * E34-S06: the clubs of a status, each with whether it has an owner; ownerlessOnly keeps the orphaned ones (paged
     * after filtering, as orphaned clubs are few).
     */
    public PageResponse<java.util.Map.Entry<ClubDetails, Boolean>> byStatusWithOwners(ClubStatus status, boolean ownerlessOnly, int page, int size) {
        int pageSize = Math.min(Math.max(size, 1), 100);
        if (!ownerlessOnly) {
            PageResponse<ClubDetails> result = byStatus(status, page, pageSize);
            java.util.Set<UUID> owned = owners.withOwner(result.items().stream().map(ClubDetails::id).toList());
            return new PageResponse<>(result.items().stream().map(d -> java.util.Map.entry(d, !owned.contains(d.id()))).toList(),
                result.page(), result.size(), result.totalElements());
        }
        List<Club> all = clubs.findByStatus(status, Sort.by(Sort.Direction.ASC, "createdAt"));
        java.util.Set<UUID> owned = owners.withOwner(all.stream().map(Club::id).toList());
        List<Club> orphaned = all.stream().filter(c -> !owned.contains(c.id())).toList();
        List<java.util.Map.Entry<ClubDetails, Boolean>> items = orphaned.stream().skip((long) Math.max(page, 0) * pageSize).limit(pageSize)
            .map(c -> java.util.Map.entry(assembler.toDetails(c), true)).toList();
        return new PageResponse<>(items, Math.max(page, 0), pageSize, orphaned.size());
    }

    public PageResponse<ClubDetails> byStatus(ClubStatus status, int page, int size) {
        page = Math.max(page, 0);                                         // ?page=-1 would be a 500
        size = Math.min(Math.max(size, 1), 100);                          // #1174: and the answer says what was used
        Page<Club> result = clubs.findByStatus(status, PageRequest.of(page, size, Sort.by(Sort.Direction.ASC, "createdAt")));
        return new PageResponse<>(result.map(assembler::toDetails).getContent(), page, size, result.getTotalElements());
    }

    private static Optional<UUID> parseUuid(String value) {
        try {
            return Optional.of(UUID.fromString(value));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
