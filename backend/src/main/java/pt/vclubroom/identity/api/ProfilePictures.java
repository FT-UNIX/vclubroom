package pt.vclubroom.identity.api;

import java.util.Optional;
import java.util.UUID;

/** Profile pictures, for reports (E42-S02): what someone shows now, and an admin's removal of a reported picture. */
public interface ProfilePictures {

    /** ref: the uploaded picture's media id, or FORTY_TWO for the 42 picture; url: the picture as it is now. */
    record PictureSnapshot(String ref, String url) { }

    /** The picture someone shows now; empty while they show initials. */
    Optional<PictureSnapshot> current(UUID userId);

    /**
     * Removes the reported picture: an upload is deleted, a 42 picture can't be chosen until it changes on 42; initials
     * show if it was showing. ConflictException PICTURE_CHANGED when that picture is gone already.
     */
    void removeByAdmin(UUID userId, String ref, String url);
}
