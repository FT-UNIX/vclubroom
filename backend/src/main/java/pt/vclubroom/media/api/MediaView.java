package pt.vclubroom.media.api;

import java.util.UUID;

/**
 * width, height: as displayed, once the Rust backend has measured the file (E62-S03); null before, for audio, and when
 * the header couldn't be read. The app only uses their ratio, to reserve the file's box before it loads.
 * url: public URL (public purposes) or presigned GET valid for app.media.download-url-ttl (private ones). name: the
 * uploaded file's name, for alt text and downloads (E38-S02 review); private attachments only, null otherwise.
 */
public record MediaView(UUID id, MediaKind kind, String contentType, long sizeBytes, Integer width, Integer height, String url,
                        String name) {
}
