package pt.vclubroom.membership.application;

import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.club.api.ClubCatalog;
import pt.vclubroom.club.api.ClubSnapshot;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.api.UserProfile;
import pt.vclubroom.membership.domain.Membership;
import pt.vclubroom.membership.domain.SystemRole;
import pt.vclubroom.membership.persistence.ClubRoleRepository;
import pt.vclubroom.membership.persistence.MembershipRepository;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;

/**
 * Profile pages (E24-S01): the person, and their clubs as far as the viewer may know them already. A club's member
 * list is for its members, so only clubs the viewer is in too are shown, plus the clubs the person owns (owners are
 * shown on every club page). Composed here because membership may read identity, not the other way round.
 */
@Service
public class ProfileService {

    /** One of the person's clubs: shared (the viewer is in it too) and/or owned by the person. */
    public record ProfileClub(UUID id, String slug, String name, boolean owner, boolean shared, String avatarUrl) { }

    public record Profile(UserProfile person, List<ProfileClub> clubs) { }

    private final UserDirectory users;
    private final MembershipRepository memberships;
    private final ClubRoleRepository roles;
    private final ClubCatalog clubs;

    private final pt.vclubroom.identity.api.Blocks blocks;

    ProfileService(UserDirectory users, MembershipRepository memberships, ClubRoleRepository roles, ClubCatalog clubs,
                   pt.vclubroom.identity.api.Blocks blocks) {
        this.blocks = blocks;
        this.users = users;
        this.memberships = memberships;
        this.roles = roles;
        this.clubs = clubs;
    }

    @Transactional(readOnly = true)
    /** #1630 (NX-3): the one answer for a profile someone can't see, whatever the reason. */
    static NotFoundException unavailable() {
        return pt.vclubroom.identity.api.ProfileAccess.notAvailable();
    }

    public Profile byLogin(Actor viewer, String login) {
        // #1630 (PF-1, NX-3): missing, merged away and blocked by them answer alike, so a block can't be probed
        UserProfile person = users.profileByLogin(login)
            .filter(p -> !blocks.blockersOf(viewer.userId()).contains(p.id()))   // ProfileAccess's rule, by name
            .orElseThrow(ProfileService::unavailable);
        if (!person.active()) {
            return new Profile(person, List.of());                       // a disabled account shows nothing more
        }
        List<Membership> theirs = memberships.findActiveOfUser(person.id());
        Set<UUID> mine = memberships.findActiveClubIds(viewer.userId());
        Map<UUID, ClubSnapshot> known = clubs.findByIds(theirs.stream().map(Membership::clubId).toList());
        Map<UUID, String> pictures = clubs.avatarUrls(known.keySet());
        return new Profile(person, theirs.stream()
            .filter(m -> known.containsKey(m.clubId()) && known.get(m.clubId()).isActive())
            .map(m -> {
                boolean owner = roles.findSystemRole(m.clubId(), SystemRole.OWNER).map(r -> m.holds(r.id())).orElse(false);
                ClubSnapshot club = known.get(m.clubId());
                return new ProfileClub(club.id(), club.slug(), club.name(), owner, mine.contains(m.clubId()), pictures.get(club.id()));
            })
            .filter(c -> c.shared() || c.owner())
            .sorted(Comparator.comparing(ProfileClub::name, String.CASE_INSENSITIVE_ORDER))
            .toList());
    }
}
