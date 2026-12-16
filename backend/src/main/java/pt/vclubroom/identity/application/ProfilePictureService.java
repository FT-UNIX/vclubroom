package pt.vclubroom.identity.application;

import java.time.Clock;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import pt.vclubroom.identity.api.ProfilePictures;
import pt.vclubroom.identity.events.ProfilePictureRemovedByAdmin;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.media.api.MediaView;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;

/**
 * Settings › Profile › picture (E42-S01): the 42 picture (the default), initials, or a picture I uploaded. An upload is
 * kept while another source shows, so it can come back; only a new upload or "Delete uploaded picture" removes it, and
 * then the file goes for good.
 */
@Service
public class ProfilePictureService implements ProfilePictures {

    /** source: FORTY_TWO, UPLOAD or INITIALS. url: what everyone sees (null: initials). The others: what I can switch to. */
    public record MyPicture(String source, String url, String fortyTwoUrl, String uploadedUrl) { }

    private final UserRepository users;
    private final MediaCatalog media;
    private final Clock clock;
    private final ApplicationEventPublisher events;

    ProfilePictureService(UserRepository users, MediaCatalog media, Clock clock, ApplicationEventPublisher events) {
        this.users = users;
        this.media = media;
        this.clock = clock;
        this.events = events;
    }

    @Transactional(readOnly = true)
    public MyPicture mine(UUID userId) {
        return view(load(userId));
    }

    /** Use the 42 picture, my uploaded one, or initials. */
    @Transactional
    public MyPicture choose(UUID userId, String source) {
        User user = load(userId);
        user.choosePicture(source == null ? "" : source, clock.instant());
        return view(user);
    }

    /** A new picture, uploaded already cropped (PROFILE_PICTURE): it shows at once, and the one it replaces is deleted. */
    @Transactional
    public MyPicture upload(UUID userId, UUID mediaId) {
        if (mediaId == null) {
            throw new InvalidRequestException("MEDIA_ID_REQUIRED", "Upload the picture first.");
        }
        User user = load(userId);
        List<MediaView> attached = media.attach(List.of(mediaId), userId, MediaPurpose.PROFILE_PICTURE);   // mine, an image
        UUID replaced = user.uploadPicture(mediaId, attached.getFirst().url(), clock.instant());
        if (replaced != null) {
            media.discard(replaced, userId);
        }
        return view(user);
    }

    /** "Delete uploaded picture": gone for good; initials show if it was the one showing. */
    @Transactional
    public MyPicture deleteUpload(UUID userId) {
        User user = load(userId);
        UUID removed = user.deleteUploadedPicture(clock.instant());
        if (removed != null) {
            media.discard(removed, userId);
        }
        return view(user);
    }

    /** E42-S02: the picture people see now, as a report keeps it: the upload's media id, or FORTY_TWO; empty for initials. */
    @Override
    @Transactional(readOnly = true)
    public Optional<PictureSnapshot> current(UUID userId) {
        return users.findById(userId).filter(u -> u.avatarUrl() != null).map(u -> "UPLOAD".equals(u.avatarSource())
            ? new PictureSnapshot(String.valueOf(u.avatarMediaId()), u.avatarUrl())
            : new PictureSnapshot("FORTY_TWO", u.avatarUrl()));
    }

    /** E42-S02: an admin removes a reported picture; the person is told (in-app and by email), never the reason. */
    @Override
    @Transactional
    public void removeByAdmin(UUID userId, String ref, String url) {
        User user = load(userId);
        UUID removed = user.removePictureByAdmin(ref, url, clock.instant());
        if (removed != null) {
            media.discard(removed, userId);
        }
        events.publishEvent(new ProfilePictureRemovedByAdmin(userId, clock.instant()));
    }

    private User load(UUID userId) {
        return users.findById(userId).orElseThrow(() -> new NotFoundException("USER_NOT_FOUND", "We couldn't find that person."));
    }

    private static MyPicture view(User u) {
        return new MyPicture(u.avatarSource(), u.avatarUrl(), u.choosableFtAvatarUrl(), u.avatarUploadUrl());
    }
}
