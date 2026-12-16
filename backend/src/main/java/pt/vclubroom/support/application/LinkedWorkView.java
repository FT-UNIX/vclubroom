package pt.vclubroom.support.application;

import pt.vclubroom.support.domain.LinkedWork;
import pt.vclubroom.support.domain.WorkState;

/**
 * Linked work as the reporter sees it: where it stands and the release it's in ("in progress, for v1.2.0"). Never the
 * tracker's issue number or title (#1823, HS-5): the tracker is private, and the page shows neither.
 */
public record LinkedWorkView(WorkState state, String milestone, boolean released) {

    static LinkedWorkView of(LinkedWork w) {
        return new LinkedWorkView(w.state(), w.milestone(), w.released());
    }
}
