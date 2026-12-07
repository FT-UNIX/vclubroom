package pt.vclubroom.social.application;

import java.util.List;
import java.util.UUID;

/**
 * How a profile looks (E32-S09): a banner, an accent from the fixed palette (ACCENTS) and up to 5 links, shown as
 * linkStyle says (E42-S03: ICON_AND_LABEL, the default; ICONS; LABELS). For a viewer across a block, all empty.
 */
public record ProfileLook(UUID bannerMediaId, String bannerUrl, String accent, List<Link> links, String linkStyle) {

    public record Link(String label, String url) { }

    /** Colours the app shows with enough contrast in light and dark themes (frontend features/profiles/accents.ts). */
    public static final List<String> ACCENTS = List.of("duck", "signal", "violet", "pink", "coral", "teal", "green", "slate");   // slate: the default

    public static final List<String> LINK_STYLES = List.of("ICON_AND_LABEL", "ICONS", "LABELS");

    static ProfileLook empty() {
        return new ProfileLook(null, null, null, List.of(), "ICON_AND_LABEL");
    }
}
