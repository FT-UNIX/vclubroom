package pt.vclubroom.space.application;

import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.group.api.GroupGrants;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.SpaceAccess;
import pt.vclubroom.space.api.SpaceAccessPolicy;
import pt.vclubroom.space.domain.Space;
import pt.vclubroom.space.persistence.SpaceRepository;

/** #1519: the spaces' side of {@link GroupGrants}. */
@Service
@Transactional(readOnly = true)
class SpaceGroupGrants implements GroupGrants {

    private final SpaceRepository spaces;
    private final SpaceAccessPolicy access;

    SpaceGroupGrants(SpaceRepository spaces, SpaceAccessPolicy access) {
        this.spaces = spaces;
        this.access = access;
    }

    @Override
    public boolean holdsWhatItGives(UUID clubId, UUID groupId, Actor actor) {
        if (actor.admin()) {                                    // break-glass, audited; SPACE_MANAGE no longer passes
            return true;
        }
        for (Space space : spaces.findReferencingGroup(groupId)) {
            if (!space.clubId().equals(clubId)) {
                continue;
            }
            SpaceAccess mine = access.forSpace(space.id(), actor);
            if (space.readRule().groupIds().contains(groupId) && !mine.canRead()
                || space.writeRule().groupIds().contains(groupId) && !mine.canWrite()) {
                return false;
            }
        }
        return true;
    }
}
