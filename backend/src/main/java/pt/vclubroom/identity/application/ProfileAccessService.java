package pt.vclubroom.identity.application;

import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.identity.api.ProfileAccess;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1630 (PF-1, NX-3): see {@link ProfileAccess}. */
@Service
class ProfileAccessService implements ProfileAccess {

    private final UserRepository users;
    private final Blocks blocks;

    ProfileAccessService(UserRepository users, Blocks blocks) {
        this.users = users;
        this.blocks = blocks;
    }

    /** The block lookup runs whatever the account says, so the answers don't differ in time either. */
    @Override
    @Transactional(readOnly = true)
    public boolean unavailable(UUID viewer, UUID person) {
        boolean blockedMe = blocks.blockersOf(viewer).contains(person);
        return blockedMe || users.findById(person).map(u -> u.mergedInto() != null).orElse(true);
    }
}
