package pt.vclubroom.membership.application;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.membership.api.ClubAuthorization;
import pt.vclubroom.membership.api.ClubPermission;
import pt.vclubroom.membership.domain.InviteLink;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.persistence.InviteLinkRepository;
import pt.vclubroom.membership.persistence.JoinRequestRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Invite links (E07-S05): members who may approve members make links that let people join at once, whatever the
 * club's join policy, for 1 hour, 1 day, 7 days or 30 days, optionally up to a number of uses, until revoked.
 */
@Service
public class InviteLinkService {

    /** The only lifetimes offered: never "no expiry". */
    static final Set<Duration> LIFETIMES = Set.of(Duration.ofHours(1), Duration.ofDays(1), Duration.ofDays(7), Duration.ofDays(30));
    static final int MAX_USES = 1000;
    static final int MAX_ACTIVE_PER_CLUB = 20;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final InviteLinkRepository links;
    private final MembershipRepository memberships;
    private final JoinRequestRepository joinRequests;
    private final MembershipAdmission admission;
    private final ClubAuthorization authorization;
    private final ClubCatalog clubs;
    private final UserDirectory users;
    private final ClubBlocks blocks;
    private final Clock clock;

    InviteLinkService(InviteLinkRepository links, MembershipRepository memberships, JoinRequestRepository joinRequests,
                      MembershipAdmission admission, ClubAuthorization authorization, ClubCatalog clubs,
                      UserDirectory users, Clock clock, ClubBlocks blocks) {
        this.blocks = blocks;
        this.links = links;
        this.memberships = memberships;
        this.joinRequests = joinRequests;
        this.admission = admission;
        this.authorization = authorization;
        this.clubs = clubs;
        this.users = users;
        this.clock = clock;
    }

    @Transactional
    public CreatedInviteLink create(Actor actor, UUID clubId, Duration lifetime, Integer maxUses) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_APPROVE);     // CLUB_NOT_ACTIVE / PERMISSION_DENIED
        if (lifetime == null || !LIFETIMES.contains(lifetime)) {
            throw new InvalidRequestException("INVITE_LINK_EXPIRY_INVALID", "Choose 1 hour, 1 day, 7 days or 30 days.");
        }
        if (maxUses != null && (maxUses < 1 || maxUses > MAX_USES)) {
            throw new InvalidRequestException("INVITE_LINK_USES_INVALID", "A use limit is between 1 and " + MAX_USES + ".");
        }
        Instant now = clock.instant();
        if (links.countActive(clubId, now) >= MAX_ACTIVE_PER_CLUB) {
            throw new BusinessRuleException("INVITE_LINK_LIMIT_REACHED",
                "This club already has " + MAX_ACTIVE_PER_CLUB + " working invite links. Revoke one first.");
        }
        String token = randomToken();
        InviteLink link = links.save(InviteLink.create(clubId, actor.userId(), token, lifetime, maxUses, now));
        return new CreatedInviteLink(AppLinks.invite(token), views(List.of(link), now).getFirst());
    }

    @Transactional(readOnly = true)
    public List<InviteLinkView> list(Actor actor, UUID clubId) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_APPROVE);
        Instant now = clock.instant();
        return views(links.findListed(clubId, now.minus(InviteLink.MAX_LIFETIME)), now);
    }

    @Transactional
    public void revoke(Actor actor, UUID clubId, UUID linkId) {
        authorization.require(clubId, actor, ClubPermission.MEMBER_APPROVE);
        links.findById(linkId).filter(l -> l.clubId().equals(clubId))
            .orElseThrow(() -> new NotFoundException("INVITE_LINK_NOT_FOUND", "This invite link isn't available."))
            .revoke(clock.instant());
    }

    /** For anyone signed in who has the link: the token is the credential. */
    @Transactional(readOnly = true)
    public InviteLinkPreview preview(Actor actor, String token) {
        InviteLink link = find(token, false);
        ClubSnapshot club = clubs.require(link.clubId());
        Instant now = clock.instant();
        InviteLink.State linkState = link.stateAt(now);
        boolean archived = club.status() == pt.vclubroom.club.api.ClubStatus.ARCHIVED;
        if (linkState != InviteLink.State.ACTIVE && !archived) {        // #1128 (H4): a dead link names nothing; IL-1:
                                                                        // an archived club's links (the archive revoked them) say so
            return new InviteLinkPreview(null, null, null, linkState.name(), link.expiresAt(), false, null, null, null, null);
        }
        String state = switch (club.status()) {
            case PENDING_APPROVAL -> "PENDING";
            case ARCHIVED -> "ARCHIVED";
            case REJECTED -> "CLUB_NOT_ACTIVE";
            // #1142: blocked reads as removed, never as "blocked".
            case ACTIVE -> removed(club.id(), actor.userId()) || blocks.isBlocked(club.id(), actor.userId()) ? "REMOVED" : "ACTIVE";
        };
        String inviter = memberships.existsActive(club.id(), link.createdBy())
            ? users.findById(link.createdBy()).map(UserSummary::displayName).orElse(null) : null;
        boolean rejected = club.status() == pt.vclubroom.club.api.ClubStatus.REJECTED;
        return new InviteLinkPreview(club.id(), club.slug(), club.name(), state, link.expiresAt(),
            memberships.existsActive(club.id(), actor.userId()), rejected ? null : inviter,
            rejected ? null : clubs.avatarUrls(List.of(club.id())).get(club.id()),
            rejected ? null : clubs.tagline(club.id()).orElse(null), rejected ? null : memberships.countActive(club.id()));
    }

    /** #1128: the club's page, after joining through a link. */
    @Transactional(readOnly = true)
    public String landingPath(String token) {
        return AppLinks.club(clubs.require(find(token, false).clubId()).slug());
    }

    /** #1128: the logged-out page's view, by the link card's rules (never the inviter; nothing for a dead link). */
    @Transactional(readOnly = true)
    public PublicInvite publicPreview(String token) {
        InviteLink link = links.findByTokenHash(InviteLink.hash(token == null ? "" : token)).orElse(null);
        ClubSnapshot club = link == null ? null : clubs.findById(link.clubId()).orElse(null);
        // IL-1 (#1206): the club first, so a link the archive revoked shows the archived state, not "unavailable".
        boolean archived = club != null && club.status() == pt.vclubroom.club.api.ClubStatus.ARCHIVED;
        if (link == null || (!archived && link.stateAt(clock.instant()) != InviteLink.State.ACTIVE)) {
            return PublicInvite.UNAVAILABLE;
        }
        String state = club == null ? null : switch (club.status()) {
            case ACTIVE -> "ACTIVE";
            case PENDING_APPROVAL -> "PENDING";
            case ARCHIVED -> "ARCHIVED";
            case REJECTED -> null;                                      // hidden clubs (HC-5) join here once they exist
        };
        if (state == null) {
            return PublicInvite.UNAVAILABLE;
        }
        return new PublicInvite(state, new PublicInvite.Club(club.name(), club.slug(),
            clubs.avatarUrls(List.of(club.id())).get(club.id()), clubs.tagline(club.id()).orElse(null),
            shownCount(memberships.countActive(club.id())).orElse(null)));
    }

    /** Joins at once. Already a member: nothing changes, and no use is counted. A pending join request is withdrawn. */
    @Transactional
    public UUID join(Actor actor, String token) {
        InviteLink link = find(token, true);
        ClubSnapshot club = clubs.require(link.clubId());
        var existing = memberships.findActive(club.id(), actor.userId());
        if (existing.isPresent()) {
            return existing.get().id();
        }
        if (!club.isActive()) {
            throw new BusinessRuleException("CLUB_NOT_ACTIVE", "This club is not accepting members.");
        }
        Instant now = clock.instant();
        switch (link.stateAt(now)) {
            case EXPIRED -> throw new BusinessRuleException("INVITE_LINK_EXPIRED", "This invite link has expired. Ask for a new one.");
            case USED_UP -> throw new BusinessRuleException("INVITE_LINK_USED_UP", "This invite link has been used as many times as it allows.");
            case REVOKED -> throw new BusinessRuleException("INVITE_LINK_REVOKED", "This invite link was turned off.");
            case ACTIVE -> { }
        }
        if (blocks.isBlocked(club.id(), actor.userId())) {                     // #1142 (AM-8)
            throw new ForbiddenException("CLUB_BLOCKED", "You can't join " + club.name() + ".");
        }
        if (removed(club.id(), actor.userId())) {
            throw new BusinessRuleException("INVITE_LINK_AFTER_REMOVAL",
                "You were removed from this club, so an invite link can't bring you back. You can ask to join instead.");
        }
        joinRequests.findPending(club.id(), actor.userId()).ifPresent(r -> r.cancel(now));
        Membership membership = admission.admit(club.id(), actor.userId(), "INVITE_LINK", now);
        link.countUse();
        links.recordUse(link.id(), actor.userId(), now);
        return membership.id();
    }

    /**
     * Whether their latest membership of the club ended in a removal for moderation (CF-2): a plain removal lets an
     * invite link bring them back like anyone. Blocks (#1142) are checked separately.
     */
    private boolean removed(UUID clubId, UUID userId) {
        return memberships.removedLast(clubId, userId);                     // shared with JoinService (#1519)
    }

    /**
     * #1128 (DV2-4, DV2-9): what a link-preview bot shows for /invite/{token}, without logging in. A link that's
     * unknown, expired, used up or revoked, and a club that was rejected, reveal nothing: the generic card.
     */
    @Transactional(readOnly = true)
    public InviteCard card(String token) {
        InviteLink link = links.findByTokenHash(InviteLink.hash(token == null ? "" : token)).orElse(null);
        ClubSnapshot club = link == null ? null : clubs.findById(link.clubId()).orElse(null);
        boolean archived = club != null && club.status() == pt.vclubroom.club.api.ClubStatus.ARCHIVED;    // IL-1
        if (club == null || (!archived && link.stateAt(clock.instant()) != InviteLink.State.ACTIVE)) {
            return InviteCard.GENERIC;
        }
        String picture = clubs.avatarUrls(List.of(club.id())).get(club.id());
        return switch (club.status()) {
            case ACTIVE -> new InviteCard(club.name() + " on Clubroom",                        // DV2-10
                clubs.tagline(club.id()).orElseGet(() -> "Join " + club.name() + ", a club at 42 Lisboa.")
                    + shownCount(memberships.countActive(club.id())).map(n -> " " + n + " members.").orElse(""), picture);
            case PENDING_APPROVAL -> new InviteCard(club.name() + " on Clubroom", club.name() + " is moving to Clubroom. Opens soon.", picture);
            case ARCHIVED -> new InviteCard(club.name() + " on Clubroom", club.name() + " was archived, so it isn't taking members.", picture);
            // Hidden clubs (HC-5) and suspended ones (#1141) get the generic card once those states exist.
            case REJECTED -> InviteCard.GENERIC;
        };
    }

    /** DV2-10: a member count only once it says something (10 or more). */
    static Optional<Long> shownCount(long n) {
        return n >= 10 ? Optional.of(n) : Optional.empty();
    }

    private InviteLink find(String token, boolean forUpdate) {
        String hash = InviteLink.hash(token == null ? "" : token);
        return (forUpdate ? links.findByTokenHashForUpdate(hash) : links.findByTokenHash(hash))
            .orElseThrow(() -> new NotFoundException("INVITE_LINK_NOT_FOUND", "This invite link doesn't exist. Check you copied all of it."));
    }

    private List<InviteLinkView> views(List<InviteLink> found, Instant now) {
        Map<UUID, UserSummary> people = users.findByIds(found.stream().map(InviteLink::createdBy).distinct().toList());
        return found.stream().map(l -> new InviteLinkView(l.id(), people.get(l.createdBy()), l.createdAt(), l.expiresAt(),
            l.maxUses(), l.uses(), l.stateAt(now), l.turnedOffByClubroomAt())).collect(Collectors.toList());
    }

    /** 24 random bytes, URL-safe: 32 characters. */
    private static String randomToken() {
        byte[] bytes = new byte[24];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
