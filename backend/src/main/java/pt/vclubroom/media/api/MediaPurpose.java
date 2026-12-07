package pt.vclubroom.media.api;

import java.util.EnumSet;
import java.util.Set;

/** What a file is for: decides its bucket (public or private) and which kinds of file are allowed. */
public enum MediaPurpose {
    POST_ATTACHMENT(false, EnumSet.allOf(MediaKind.class)),
    CHAT_ATTACHMENT(false, EnumSet.allOf(MediaKind.class)),
    CLUB_AVATAR(true, EnumSet.of(MediaKind.IMAGE)),
    CLUB_BANNER(true, EnumSet.of(MediaKind.IMAGE)),
    EVENT_COVER(true, EnumSet.of(MediaKind.IMAGE)),
    PROFILE_BANNER(true, EnumSet.of(MediaKind.IMAGE)),          // E32-S09
    PROFILE_PICTURE(true, EnumSet.of(MediaKind.IMAGE)),         // E42-S01: cropped to 512×512 in the browser
    GROUP_PICTURE(false, EnumSet.of(MediaKind.IMAGE)),          // E38-S04: private, only the group's people
    EMOJI(true, EnumSet.of(MediaKind.IMAGE), 256 * 1024, Set.of("image/png", "image/gif", "image/webp"));   // E39-S01

    private final boolean publicAccess;
    private final Set<MediaKind> allowedKinds;
    private final long maxBytes;                 // 0: the kind's limit only
    private final Set<String> contentTypes;      // empty: whatever the kind allows

    MediaPurpose(boolean publicAccess, Set<MediaKind> allowedKinds) {
        this(publicAccess, allowedKinds, 0, Set.of());
    }

    MediaPurpose(boolean publicAccess, Set<MediaKind> allowedKinds, long maxBytes, Set<String> contentTypes) {
        this.publicAccess = publicAccess;
        this.allowedKinds = allowedKinds;
        this.maxBytes = maxBytes;
        this.contentTypes = contentTypes;
    }

    public boolean isPublic() { return publicAccess; }
    public boolean allows(MediaKind kind) { return allowedKinds.contains(kind); }

    /** The largest file for this purpose, given the kind's own limit. */
    public long maxBytes(long kindLimit) { return maxBytes > 0 ? Math.min(maxBytes, kindLimit) : kindLimit; }

    /** Whether this purpose takes this content type (beyond what the kind allows). */
    public boolean allowsContentType(String contentType) { return contentTypes.isEmpty() || contentTypes.contains(contentType); }
}
