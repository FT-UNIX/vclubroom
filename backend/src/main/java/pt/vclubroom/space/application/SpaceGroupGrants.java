package pt.vclubroom.space.application;

import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.group.api.GroupGrants;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.domain.Space;
import pt.vclubroom.space.persistence.SpaceRepository;

/**
 * #1519: the spaces' side of {@link GroupGrants}: who may change a group is someone the rules of every space it opens
 * already let in (or SPACE_ACCESS_ALL), compared on the rules themselves, so an archived space or club doesn't lock its
 * owners out of their groups. Owners and admins (break-glass, audited) always may.
 */
@Service
@Transactional(readOnly = true)
class SpaceGroupGrants implements GroupGrants {

    private final SpaceRepository spaces;
    private final SpaceAccessEvaluator evaluator;
    private final pt.vclubroom.club.api.ClubCatalog clubs;
    private final pt.vclubroom.membership.api.ClubAuthorization authorization;

    SpaceGroupGrants(SpaceRepository spaces, SpaceAccessEvaluator evaluator, pt.vclubroom.club.api.ClubCatalog clubs,
                     pt.vclubroom.membership.api.ClubAuthorization authorization) {
        this.spaces = spaces;
        this.evaluator = evaluator;
        this.clubs = clubs;
        this.authorization = authorization;
    }

    @Override
    public boolean holdsWhatItGives(UUID clubId, UUID groupId, Actor actor) {
        if (actor.admin() || authorization.isOwner(clubId, actor.userId())) {
            return true;
        }
        var club = clubs.require(clubId);
        for (Space space : spaces.findReferencingGroup(groupId)) {
            if (!space.clubId().equals(clubId)) {
                continue;
            }
            boolean inRead = space.readRule().groupIds().contains(groupId);
            boolean inWrite = space.writeRule().groupIds().contains(groupId);
            if ((inRead || inWrite) && !evaluator.passesRules(space, actor, club, inWrite)) {
                return false;
            }
        }
        return true;
    }
}
