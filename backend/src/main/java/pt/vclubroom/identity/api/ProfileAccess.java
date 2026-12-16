package pt.vclubroom.identity.api;

import java.util.UUID;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * #1630 (PF-1, NX-3): whether a person's profile, or any part of it fetched by their id, is someone's to see. Missing
 * and merged into another account (by id; by name, E37-S04's old names lead on) answer the same 404. A block doesn't
 * (U-152 A): across one, both still see the other's profile, minus Follow, Friend and Message, and nothing says so.
 */
public interface ProfileAccess {

    /** True when {@code person}'s profile isn't {@code viewer}'s to see. */
    boolean unavailable(UUID viewer, UUID person);

    /** The one answer for all of them. */
    static NotFoundException notAvailable() {
        return new NotFoundException("USER_NOT_FOUND", "This profile isn't available.");
    }

    /** Refuses as {@link #notAvailable()} when it's unavailable. */
    default void require(UUID viewer, UUID person) {
        if (unavailable(viewer, person)) {
            throw notAvailable();
        }
    }
}
