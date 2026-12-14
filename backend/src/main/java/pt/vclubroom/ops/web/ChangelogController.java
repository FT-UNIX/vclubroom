package pt.vclubroom.ops.web;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.ops.application.Changelog;
import pt.vclubroom.ops.application.ReleaseNotes;

/** Public (E19-S03): SecurityConfig lets anyone call /api/public/**. */
@RestController
class ChangelogController {

    private final ReleaseNotes releaseNotes;
    private final pt.vclubroom.shared.config.Cutover cutover;
    private final java.time.Clock clock;

    ChangelogController(ReleaseNotes releaseNotes, pt.vclubroom.shared.config.Cutover cutover, java.time.Clock clock) {
        this.releaseNotes = releaseNotes;
        this.cutover = cutover;
        this.clock = clock;
    }

    @GetMapping("/api/public/changelog")
    Changelog changelog() {
        // #1611 SWW-4: when carried-over logins end, for public pages; FP-1: only once the cut-over has passed, so a
        // cut-over set ahead of time isn't published on this public, cached page
        return releaseNotes.changelog().withSessionsEndAt(cutover.passed(clock.instant())
            ? cutover.at().plus(pt.vclubroom.shared.config.Cutover.CARRY) : null);
    }
}
