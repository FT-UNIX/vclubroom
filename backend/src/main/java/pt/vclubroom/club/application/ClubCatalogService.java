package pt.vclubroom.club.application;

import java.util.Collection;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.club.domain.Club;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaView;
import pt.vclubroom.shared.error.NotFoundException;

/** Implementation of the public API. Returns snapshots, never entities. */
@Service
@Transactional(readOnly = true)
class ClubCatalogService implements ClubCatalog {

    private final ClubRepository clubs;
    private final MediaCatalog media;

    ClubCatalogService(ClubRepository clubs, MediaCatalog media) {
        this.clubs = clubs;
        this.media = media;
    }

    @Override
    public Optional<ClubSnapshot> findById(UUID clubId) {
        return clubs.findById(clubId).map(ClubCatalogService::snapshot);
    }

    @Override
    public Optional<String> tagline(UUID clubId) {
        return clubs.findById(clubId).map(Club::tagline).filter(t -> t != null && !t.isBlank());
    }

    @Override
    public Optional<ClubSnapshot> findBySlug(String slug) {
        return clubs.findBySlug(slug).or(() -> clubs.findIdByAlias(slug).flatMap(clubs::findById))   // old addresses too (E04-S05)
            .map(ClubCatalogService::snapshot);
    }

    @Override
    public Map<UUID, ClubSnapshot> findByIds(Collection<UUID> clubIds) {
        if (clubIds.isEmpty()) {
            return Map.of();
        }
        return clubs.findByIdIn(clubIds).stream()
            .map(ClubCatalogService::snapshot)
            .collect(Collectors.toMap(ClubSnapshot::id, Function.identity()));
    }

    @Override
    public Map<UUID, String> avatarUrls(Collection<UUID> clubIds) {
        if (clubIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, UUID> avatarByClub = clubs.findByIdIn(clubIds).stream().filter(c -> c.avatarMediaId() != null)
            .collect(Collectors.toMap(Club::id, Club::avatarMediaId));
        if (avatarByClub.isEmpty()) {
            return Map.of();
        }
        Map<UUID, MediaView> resolved = media.resolve(avatarByClub.values());
        return avatarByClub.entrySet().stream()
            .filter(e -> resolved.containsKey(e.getValue()) && Objects.nonNull(resolved.get(e.getValue()).url()))
            .collect(Collectors.toMap(Map.Entry::getKey, e -> resolved.get(e.getValue()).url()));
    }

    @Override
    public ClubSnapshot require(UUID clubId) {
        return findById(clubId).orElseThrow(() -> new NotFoundException("CLUB_NOT_FOUND", "This club isn't available."));
    }

    private static ClubSnapshot snapshot(Club c) {
        return new ClubSnapshot(c.id(), c.slug(), c.name(), c.status(), c.joinPolicy(), c.currentEra());
    }
}