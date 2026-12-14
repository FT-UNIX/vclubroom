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

    ChangelogController(ReleaseNotes releaseNotes, pt.vclubroom.shared.config.Cutover cutover) {
        this.releaseNotes = releaseNotes;
        this.cutover = cutover;
    }

    @GetMapping("/api/public/changelog")
    Changelog changelog() {
        java.time.Instant cut = cutover.at();      // #1611 SWW-4: when carried-over logins end, for public pages
        return releaseNotes.changelog().withSessionsEndAt(cut == null ? null
            : cut.plus(pt.vclubroom.shared.config.Cutover.CARRY));
    }
}
