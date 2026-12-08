package pt.vclubroom.social.application;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.identity.api.Blocks;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.shared.error.InvalidRequestException;

/** The profile look (E32-S09): a banner, an accent and links, chosen by each person, seen by everyone not blocked. */
@Service
public class ProfileLookService {

    static final int MAX_LINKS = 5;

    private final NamedParameterJdbcTemplate jdbc;
    private final MediaCatalog media;
    private final Blocks blocks;
    private final ObjectMapper json;
    private final LinkIcons icons;

    ProfileLookService(NamedParameterJdbcTemplate jdbc, MediaCatalog media, Blocks blocks, ObjectMapper json, LinkIcons icons) {
        this.jdbc = jdbc;
        this.media = media;
        this.blocks = blocks;
        this.json = json;
        this.icons = icons;
    }

    @Transactional(readOnly = true)
    public ProfileLook of(UUID viewer, UUID userId) {
        if (!viewer.equals(userId) && blocks.eitherBlocked(viewer, userId)) {
            return ProfileLook.empty();
        }
        return jdbc.query("select * from social.profile_looks where user_id = :id", new MapSqlParameterSource("id", userId), (rs, n) -> {
                UUID banner = rs.getObject("banner_media_id", UUID.class);
                var resolved = banner == null ? null : media.resolve(List.of(banner)).get(banner);
                String url = resolved == null ? null : resolved.url();
                return new ProfileLook(banner, url, rs.getString("accent"), links(rs.getString("links")), rs.getString("link_style"));
            })
            .stream().findFirst().orElse(ProfileLook.empty());
    }

    @Transactional
    public ProfileLook change(UUID me, ProfileLook look) {
        String accent = look == null ? null : look.accent();
        if (accent != null && !ProfileLook.ACCENTS.contains(accent)) {
            throw new InvalidRequestException("PROFILE_ACCENT_INVALID", "Pick one of the accent colours.");
        }
        List<ProfileLook.Link> links = new ArrayList<>();
        for (ProfileLook.Link link : look == null || look.links() == null ? List.<ProfileLook.Link>of() : look.links()) {
            links.add(validLink(link));
        }
        if (links.size() > MAX_LINKS) {
            throw new InvalidRequestException("PROFILE_TOO_MANY_LINKS", "Up to " + MAX_LINKS + " links.");
        }
        String linkStyle = look == null ? null : look.linkStyle();                // null: keep what's saved (E42-S03)
        if (linkStyle != null && !ProfileLook.LINK_STYLES.contains(linkStyle)) {
            throw new InvalidRequestException("PROFILE_LINK_STYLE_INVALID", "Show links as ICON_AND_LABEL, ICONS or LABELS.");
        }
        UUID banner = look == null ? null : look.bannerMediaId();
        List<UUID> saved = jdbc.query("select banner_media_id from social.profile_looks where user_id = :me", new MapSqlParameterSource("me", me),
            (rs, n) -> rs.getObject(1, UUID.class));
        UUID current = saved.isEmpty() ? null : saved.getFirst();                // null when saved without a banner (findFirst can't)
        if (banner != null && !banner.equals(current)) {
            media.attach(List.of(banner), me, MediaPurpose.PROFILE_BANNER);       // mine, uploaded, an image
        }
        jdbc.update("""
            insert into social.profile_looks (user_id, banner_media_id, accent, links, link_style)
            values (:me, :banner, :accent, cast(:links as jsonb), coalesce(:style, 'ICON_AND_LABEL'))
            on conflict (user_id) do update set banner_media_id = excluded.banner_media_id, accent = excluded.accent, links = excluded.links,
                link_style = coalesce(:style, social.profile_looks.link_style)""",
            new MapSqlParameterSource("me", me).addValue("banner", banner).addValue("accent", accent).addValue("links", toJson(links))
                .addValue("style", linkStyle));
        icons.queue(links.stream().map(l -> LinkIcons.hostOf(l.url())).toList());          // E42-S04: their icons, soon
        return of(me, me);
    }

    /** https:// only, up to 300 characters, with a label of up to 30. An address without a scheme gets https://. */
    static ProfileLook.Link validLink(ProfileLook.Link link) {
        String url = withScheme(link == null || link.url() == null ? "" : link.url().strip());
        String label = link == null || link.label() == null || link.label().isBlank() ? null : link.label().strip();
        try {
            URI uri = URI.create(url);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || url.length() > 300) {
                throw new IllegalArgumentException();
            }
        } catch (IllegalArgumentException e) {
            throw new InvalidRequestException("PROFILE_LINK_INVALID", "Links must be https:// addresses.");
        }
        if (label != null && label.length() > 30) {
            throw new InvalidRequestException("PROFILE_LINK_LABEL_TOO_LONG", "A link's label has up to 30 characters.");
        }
        return new ProfileLook.Link(label, url);
    }

    /**
     * "github.com/ana" → "https://github.com/ana"; anything that already names a scheme stays as typed. "host:443/x" is a
     * host and port, not a scheme (a scheme is never followed by a digit).
     */
    static String withScheme(String url) {
        return url.isEmpty() || url.matches("(?is)^[a-z][a-z0-9+.-]*:(?!\\d).*") ? url : "https://" + url.replaceFirst("^/+", "");
    }

    private List<ProfileLook.Link> links(String value) {
        try {
            return value == null ? List.of() : json.readValue(value, new TypeReference<List<ProfileLook.Link>>() { });
        } catch (Exception e) {
            return List.of();
        }
    }

    private String toJson(List<ProfileLook.Link> links) {
        try {
            return json.writeValueAsString(links);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
