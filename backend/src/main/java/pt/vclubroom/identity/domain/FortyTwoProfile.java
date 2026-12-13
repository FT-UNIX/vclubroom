package pt.vclubroom.identity.domain;

import java.util.List;

/**
 * Normalised subset of GET https://api.intra.42.fr/v2/me. active (E28-S02, OIDC's ft_active): whether a cursus is still
 * running for them (not ended, not blackholed); staff count as active; null when 42 sent no cursus at all.
 */
public record FortyTwoProfile(long ftId,
                              String login,
                              String email,
                              String displayName,
                              String avatarUrl,
                              Integer poolYear,
                              String poolMonth,
                              boolean alumni,
                              boolean staff,
                              List<String> campusNames,
                              List<String> cursusSlugs,
                              Boolean active,
                              Long campusId) {

    /** 42 Lisboa's campus id on the 42 API: the default home campus (app.forty-two.home-campus-id). */
    public static final long LISBOA_CAMPUS_ID = 38;

    /**
     * Tests and older callers, without 42's campus id: a campus named "Lisboa" stands for 42 Lisboa. The /v2/me mapper
     * always passes the id.
     */
    public FortyTwoProfile(long ftId, String login, String email, String displayName, String avatarUrl, Integer poolYear,
                           String poolMonth, boolean alumni, boolean staff, List<String> campusNames, List<String> cursusSlugs,
                           Boolean active) {
        this(ftId, login, email, displayName, avatarUrl, poolYear, poolMonth, alumni, staff, campusNames, cursusSlugs, active,
            campusNames != null && campusNames.contains("Lisboa") ? LISBOA_CAMPUS_ID : null);
    }

    /** Without the cursus state (tests and older callers): unknown. */
    public FortyTwoProfile(long ftId, String login, String email, String displayName, String avatarUrl, Integer poolYear,
                           String poolMonth, boolean alumni, boolean staff, List<String> campusNames, List<String> cursusSlugs) {
        this(ftId, login, email, displayName, avatarUrl, poolYear, poolMonth, alumni, staff, campusNames, cursusSlugs, (Boolean) null);
    }

    /** #1323: whether the person's primary campus is the home one. */
    public boolean atHome(long homeCampusId) {
        return campusId != null && campusId == homeCampusId;
    }

    /**
     * #1323 (C-2, C-3): 42's staff and alumni flags are global; they count here only for the home campus. Anyone else
     * is neither staff nor alumni to Clubroom.
     */
    public FortyTwoProfile forCampus(long homeCampusId) {
        boolean home = atHome(homeCampusId);
        return new FortyTwoProfile(ftId, login, email, displayName, avatarUrl, poolYear, poolMonth, alumni && home,
            staff && home, campusNames, cursusSlugs, active, campusId);
    }
}
