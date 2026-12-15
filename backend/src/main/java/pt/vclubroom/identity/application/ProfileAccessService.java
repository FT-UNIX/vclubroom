package pt.vclubroom.identity.application;

import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.ProfileAccess;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1630 (PF-1, NX-3): see {@link ProfileAccess}. */
@Service
class ProfileAccessService implements ProfileAccess {

    private final UserRepository users;

    ProfileAccessService(UserRepository users) {
        this.users = users;
    }

    /** Missing or merged away. Not a block (U-152 A): across one, both still see the other's profile. */
    @Override
    @Transactional(readOnly = true)
    public boolean unavailable(UUID viewer, UUID person) {
        return users.findById(person).map(u -> u.mergedInto() != null).orElse(true);
    }
}
