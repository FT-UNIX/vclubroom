package pt.vclubroom.ops.application;

import java.time.Instant;
import java.util.List;

/**
 * GET /api/public/changelog (E19-S03): the releases, newest first, the first one without a version being what isn't
 * released yet; current is the latest release. Only what users notice (features, fixes, performance), and no authors.
 */
public record Changelog(String current, List<Release> releases, Instant sessionsEndAt) {

    /**
     * #1611 SWW-4: when logins carried over from before the 1.5.0 cut-over end (the cut-over + 7 days), for the public
     * What's new and Help lines that read it; null while no cut-over is set.
     */
    public Changelog(String current, List<Release> releases) {
        this(current, releases, null);
    }

    public Changelog withSessionsEndAt(Instant at) {
        return new Changelog(current, releases, at);
    }

    /** version: "v1.1.0", or null for what is merged but not released yet (date null too). */
    public record Release(String version, Instant date, List<Section> sections) { }

    /** title: "Features", "Fixes" or "Performance" (cliff.toml). */
    public record Section(String title, List<Change> changes) { }

    /** scope: the backlog ID ("E17-S02"), if any. */
    public record Change(String scope, String description, boolean breaking) { }
}
