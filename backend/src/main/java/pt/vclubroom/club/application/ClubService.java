package pt.vclubroom.club.application;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ArchivedBy;
import pt.vclubroom.club.api.ClubStatus;
import pt.vclubroom.club.domain.Club;
import pt.vclubroom.club.domain.Slug;
import pt.vclubroom.club.events.ClubApproved;
import pt.vclubroom.club.events.ClubArchived;
import pt.vclubroom.club.events.ClubCreationRequested;
import pt.vclubroom.club.events.ClubProfileUpdated;
import pt.vclubroom.club.events.ClubRejected;
import pt.vclubroom.club.events.ClubRestored;
import pt.vclubroom.club.persistence.ClubRepository;
import pt.vclubroom.club.spi.ClubManagementGuard;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/** Club use cases that change state. */
@Service
public class ClubService {

    private final org.springframework.jdbc.core.JdbcTemplate aliases;

    private final ClubRepository clubs;
    private final ClubManagementGuard managementGuard;
    private final MediaCatalog mediaCatalog;
    private final ClubDetailsAssembler assembler;
    private final ClubProperties properties;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final pt.vclubroom.club.persistence.RevivalRequestRepository revivals;
    private final pt.vclubroom.identity.api.UserDirectory users;

    public ClubService(ClubRepository clubs, ClubManagementGuard managementGuard, MediaCatalog mediaCatalog,
                       ClubDetailsAssembler assembler, ClubProperties properties, ApplicationEventPublisher events,
                       Clock clock, org.springframework.jdbc.core.JdbcTemplate aliases,
                       pt.vclubroom.club.persistence.RevivalRequestRepository revivals,
                       pt.vclubroom.identity.api.UserDirectory users) {
        this.revivals = revivals;
        this.users = users;
        this.aliases = aliases;
        this.clubs = clubs;
        this.managementGuard = managementGuard;
        this.mediaCatalog = mediaCatalog;
        this.assembler = assembler;
        this.properties = properties;
        this.events = events;
        this.clock = clock;
    }

    @Transactional
    public ClubDetails requestCreation(Actor actor, CreateClubCommand cmd) {
        requireNotGuest(actor.userId());                                                 // #1767
        properties.requireValidCategory(cmd.category());
        long pending = clubs.countByFounderIdAndStatus(actor.userId(), ClubStatus.PENDING_APPROVAL);
        if (pending >= properties.maxPendingRequestsPerUser()) {
            throw new BusinessRuleException("TOO_MANY_PENDING_REQUESTS",
                "You already have " + pending + " club requests waiting for review.");
        }
        Instant now = clock.instant();
        Club club = Club.requestCreation(uniqueSlug(Slug.fromName(cmd.name())), cmd.name(), cmd.tagline(),
            cmd.description(), cmd.category(), cmd.tags(), actor.userId(), now, cmd.joinPolicy());
        clubs.save(club);
        events.publishEvent(new ClubCreationRequested(club.id(), club.slug(), club.name(), actor.userId(), now));
        return assembler.toDetails(club);
    }

    /** PENDING_APPROVAL → ACTIVE, era 1. Membership, space, discovery and history react to the events (club.md §8.2). */
    @Transactional
    public ClubDetails approve(Actor actor, UUID clubId) {
        requireAdmin(actor);
        Club club = load(clubId);
        if (club.status() == ClubStatus.PENDING_APPROVAL) {          // CLUB_NOT_PENDING first, as before
            requireCanOwn(users, club.founderId());                  // approving names the founder owner
        }
        Instant now = clock.instant();
        club.approve(actor.userId(), now);
        events.publishEvent(new ClubApproved(club.id(), club.slug(), club.name(), club.founderId(),
            actor.userId(), club.currentEra(), now, club.joinPolicy()));
        events.publishEvent(profileUpdated(club, now));
        return assembler.toDetails(club);
    }

    /**
     * E04-S05: a club's new address. Those who manage its settings (and admins) change it; the old address is kept as
     * an alias, so old links keep working and redirect. An address can't belong to another club, current or old.
     */
    @Transactional
    public ClubDetails changeSlug(Actor actor, UUID clubId, String requested) {
        Club club = load(clubId);
        requireEditor(club, actor);
        if (club.status() != ClubStatus.ACTIVE) {          // pending: only its founder or an admin gets here, so it's named
            throw new BusinessRuleException("CLUB_NOT_ACTIVE", "You can change " + club.name() + "'s address once it's approved.");
        }
        Slug slug = new Slug(requested == null ? "" : requested.strip().toLowerCase(java.util.Locale.ROOT));    // INVALID_SLUG
        if (slug.value().equals(club.slug())) {
            return assembler.toDetails(club);
        }
        boolean taken = clubs.existsBySlug(slug.value())
            || clubs.findIdByAlias(slug.value()).filter(owner -> !owner.equals(clubId)).isPresent();
        if (taken) {
            throw new pt.vclubroom.shared.error.ConflictException("SLUG_TAKEN", "Another club uses that address.");
        }
        Instant now = clock.instant();
        aliases.update("delete from club.slug_aliases where slug = ?", slug.value());                  // taking one back
        aliases.update("insert into club.slug_aliases (slug, club_id, created_at) values (?, ?, ?) on conflict do nothing",
            club.slug(), clubId, java.sql.Timestamp.from(now));
        club.changeSlug(slug, now);
        clubs.saveAndFlush(club);
        events.publishEvent(profileUpdated(club, now));                                              // discovery's card
        return assembler.toDetails(club);
    }

    /** PENDING_APPROVAL → REJECTED (final). The reason is shown to the founder in "My requests". */
    @Transactional
    public ClubDetails reject(Actor actor, UUID clubId, String reason) {
        requireAdmin(actor);
        Club club = load(clubId);
        Instant now = clock.instant();
        club.reject(actor.userId(), reason, now);
        events.publishEvent(new ClubRejected(club.id(), club.name(), club.founderId(), actor.userId(), reason, now));
        return assembler.toDetails(club);
    }

    /**
     * ACTIVE → ARCHIVED (D-13): the current era ends. From now on every write is refused, because the other modules
     * accept writes only in ACTIVE clubs (BR-02), and everything stays readable. The reason is public.
     */
    @Transactional
    public ClubDetails archive(Actor actor, UUID clubId, String reason) {
        requireAdmin(actor);
        return archive(actor, load(clubId), reason, ArchivedBy.ADMIN);
    }

    /**
     * #1393 (U-291 A): the club's owners archive it, with the same effects as an admin's archival, and may restore it
     * for 30 days. An admin who is also an owner archives as an owner here.
     */
    @Transactional
    public ClubDetails archiveAsOwner(Actor actor, UUID clubId, String reason) {
        Club club = load(clubId);
        requireOwner(actor, club);
        String why = pt.vclubroom.shared.error.AuditReasons.optional(reason);   // A1206-2 (PT-31): optional, up to 500
        return archive(actor, club, why, ArchivedBy.OWNERS);
    }

    private ClubDetails archive(Actor actor, Club club, String reason, ArchivedBy by) {
        Instant now = clock.instant();
        int endedEra = club.currentEra();
        club.archive(actor.userId(), reason, by, now);                    // CLUB_ALREADY_ARCHIVED; CLUB_NOT_ACTIVE
        events.publishEvent(new ClubArchived(club.id(), club.name(), endedEra, actor.userId(), reason, now, by.name()));
        events.publishEvent(profileUpdated(club, now));                    // discovery: the "Archived" badge
        return assembler.toDetails(club);
    }

    /**
     * #1206 (CM2-7): admins restore an archived club within 30 days; its owners too (#1393), when they archived it
     * themselves. The same era goes on, with the same owners.
     */
    @Transactional
    /**
     * asAdmin: through the admin console (ClubAdminController), where an admin restores any archival. Anywhere else,
     * even an admin restores only as an owner, and only what the owners archived.
     */
    public ClubDetails restore(Actor actor, UUID clubId, boolean asAdmin) {
        Club club = load(clubId);
        boolean admin = asAdmin && actor.admin();
        if (!admin) {
            requireOwner(actor, club);
            if (club.archivedBy() == ArchivedBy.ADMIN) {
                throw new ForbiddenException("CLUB_ARCHIVED_BY_ADMIN",
                    "Clubroom's admins archived " + club.name() + ", so only they can restore it.");
            }
        }
        Instant now = clock.instant();
        club.restore(now);                                                 // CLUB_NOT_ARCHIVED; CLUB_RESTORE_EXPIRED
        // Back as it was: nobody needs to revive it any more.
        revivals.findByClubIdAndStatus(club.id(), pt.vclubroom.club.domain.RevivalStatus.PENDING)
            // L1206-2: not a refusal, though it closes as one
            .forEach(r -> r.reject(actor.userId(), club.name() + " was restored, so it doesn't need reviving.", now));
        events.publishEvent(new ClubRestored(club.id(), club.name(), club.currentEra(), actor.userId(), now,
            admin ? "ADMIN" : "OWNERS"));
        events.publishEvent(profileUpdated(club, now));                    // discovery: the badge goes
        return assembler.toDetails(club);
    }

    private void requireOwner(Actor actor, Club club) {
        if (!managementGuard.isOwner(club.id(), actor.userId())) {
            throw new ForbiddenException("NOT_CLUB_OWNER", "Only the club's owners can do this.");
        }
    }

    /**
     * A partial update (club.md §8.5). A pending club is edited by its founder (or an admin); an active one by whoever
     * holds CLUB_SETTINGS_MANAGE, which membership answers through the SPI. New images must be the actor's own
     * uploads for the right purpose (BR-19). Switching to OPEN lets everyone waiting in (membership listens).
     */
    @Transactional
    public ClubDetails updateProfile(Actor actor, UUID clubId, UpdateClubCommand cmd) {
        Club club = load(clubId);
        requireEditor(club, actor);
        properties.requireValidCategory(cmd.category());

        if (cmd.avatarMediaId() != null && !cmd.avatarMediaId().equals(club.avatarMediaId())) {
            mediaCatalog.attach(List.of(cmd.avatarMediaId()), actor.userId(), MediaPurpose.CLUB_AVATAR);
        }
        if (cmd.bannerMediaId() != null && !cmd.bannerMediaId().equals(club.bannerMediaId())) {
            mediaCatalog.attach(List.of(cmd.bannerMediaId()), actor.userId(), MediaPurpose.CLUB_BANNER);
        }

        Instant now = clock.instant();
        club.updateProfile(cmd.name(), cmd.tagline(), cmd.description(), cmd.category(), cmd.tags(),
            cmd.avatarMediaId(), cmd.bannerMediaId(), now);
        if (cmd.joinPolicy() != null && cmd.joinPolicy() != club.joinPolicy()) {
            if (club.status() == ClubStatus.PENDING_APPROVAL) {            // #1768: only its founder or an admin gets here
                throw new BusinessRuleException("CLUB_NOT_ACTIVE", "You can change how people join once " + club.name() + " is approved.");
            }
            club.changeJoinPolicy(cmd.joinPolicy(), now);                  // CLUB_NOT_ACTIVE unless ACTIVE
        }
        events.publishEvent(profileUpdated(club, now));                    // discovery; membership on OPEN
        return assembler.toDetails(club);
    }

    private ClubProfileUpdated profileUpdated(Club club, Instant now) {
        return new ClubProfileUpdated(club.id(), club.slug(), club.name(), club.tagline(), club.description(),
            club.category(), club.tags(), club.avatarMediaId(), club.bannerMediaId(), club.joinPolicy(),
            club.status(), club.currentEra(), now);
    }

    /** "chess-club", then "chess-club-2", "chess-club-3"… (BR-01: slugs are unique). */
    private Slug uniqueSlug(Slug base) {
        Slug candidate = base;
        int n = 2;
        while (clubs.existsBySlug(candidate.value())) {
            candidate = base.withSuffix(n++);
        }
        return candidate;
    }

    private Club load(UUID clubId) {
        return clubs.findWithErasById(clubId)
            .orElseThrow(() -> new NotFoundException("CLUB_NOT_FOUND", "This club isn't available."));
    }

    /** /api/admin/** already requires ROLE_ADMIN; the service checks again so no other caller can skip it. */
    private static void requireAdmin(Actor actor) {
        if (!actor.admin()) {
            throw new ForbiddenException("ADMIN_ONLY", "Only admins can do this.");
        }
    }

    /**
     * #1768: who may edit a club, its status first. Archived or rejected: CLUB_NOT_ACTIVE in its words (never "you need
     * a permission" its owner has). Pending: its founder, or an admin; anyone else NOT_CLUB_FOUNDER, which names it only
     * to an admin (who may see it, and edits it anyway), so "this club". Active: CLUB_SETTINGS_MANAGE.
     */
    private void requireEditor(Club club, Actor actor) {
        switch (club.status()) {
            case ACTIVE -> {
                if (!managementGuard.canManageSettings(club.id(), actor)) {
                    throw editTheClub(club.name());
                }
            }
            case PENDING_APPROVAL -> {
                if (!actor.admin() && !club.founderId().equals(actor.userId())) {
                    throw new ForbiddenException("NOT_CLUB_FOUNDER",
                        "Only the person who asked for this club can edit it until it's approved.");
                }
            }
            default -> throw new BusinessRuleException("CLUB_NOT_ACTIVE", club.status().readOnly());
        }
    }

    /**
     * PERMISSION_DENIED for editing a club, in the person's words (#1768, failure-copy): the role editor's "Edit the club"
     * (CLUB_SETTINGS_MANAGE, membership's catalogue), as every other club permission says it.
     */
    private static ForbiddenException editTheClub(String club) {
        return new ForbiddenException("PERMISSION_DENIED", "You need the “Edit the club” permission in " + club + " for this.",
            java.util.Map.of("permission", "CLUB_SETTINGS_MANAGE"));
    }

    static final String GUEST_CANNOT_START_CLUB = "GUEST_CANNOT_START_CLUB";

    /** #1194 (U-191 A, FD-13), #1767: a guest from another campus can't start a club, nor ask to revive one. */
    void requireNotGuest(UUID userId) {
        if (users.isGuest(userId)) {
            throw new pt.vclubroom.shared.error.ForbiddenException(GUEST_CANNOT_START_CLUB,
                "Starting a club is for 42 Lisboa students and staff.");
        }
    }

    /**
     * #1194 (FD-13b G-4): an admin's approval makes the founder (a club request) or the requester (a revival) an owner,
     * so it's refused when they've become a guest since they asked: requested before the rule, or their campus changed.
     * The admin turns the request down instead (the queue's button says Turn down). The name is isolated (U+2068 … U+2069), so a right-to-left one can't reorder
     * the sentence around it.
     */
    static void requireCanOwn(pt.vclubroom.identity.api.UserDirectory users, UUID userId) {
        if (users.isGuest(userId)) {
            String name = users.findById(userId).map(pt.vclubroom.identity.api.UserSummary::displayName).orElse("This person");
            throw new pt.vclubroom.shared.error.ForbiddenException("GUEST_CANNOT_OWN_CLUB",
                "\u2068" + name + "\u2069 is a guest from another campus, so they can't own a club. Turn down the request instead.");
        }
    }
}
