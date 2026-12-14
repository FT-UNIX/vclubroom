package pt.vclubroom.group.api;

import java.util.UUID;
import pt.vclubroom.shared.security.Actor;

/**
 * #1519: what a club group gives is reading or writing the spaces whose rules name it. Whoever changes who is in it, or
 * deletes it, must already have that themselves, so GROUP_MANAGE can't be turned into access to a private space.
 * Answered by the space module, which holds those rules.
 */
public interface GroupGrants {

    /**
     * Whether the actor, through their own access, already reads every space whose read rule names the group and writes
     * every one whose write rule does (true when none does), or holds SPACE_MANAGE in the club.
     */
    boolean holdsWhatItGives(UUID clubId, UUID groupId, Actor actor);
}
