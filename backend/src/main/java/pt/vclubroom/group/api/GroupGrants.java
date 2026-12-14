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
     * Whether the actor's own place in the club already passes the read rule of every space that names the group, and
     * the write rule of every space whose write rule does (true when none does), judged on the rules whether or not the
     * space or club is archived; SPACE_ACCESS_ALL passes every rule. Owners and admins always do. SPACE_MANAGE alone
     * doesn't.
     */
    boolean holdsWhatItGives(UUID clubId, UUID groupId, Actor actor);
}
