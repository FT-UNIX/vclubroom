package pt.vclubroom.club.api;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** #1768: CLUB_NOT_ACTIVE says what the club's state means to people, never its raw status (failure-copy). */
class ClubStatusWordsTests {

    @Test
    void archivedSaysSoAndEveryOtherStatusIsReadOnlyForNow() {
        assertThat(ClubStatus.ARCHIVED.readOnly()).isEqualTo("This club is archived.");
        assertThat(ClubStatus.PENDING_APPROVAL.readOnly()).isEqualTo("This club is read-only for now.");
        assertThat(ClubStatus.REJECTED.readOnly()).isEqualTo("This club is read-only for now.");
        assertThat(ClubStatus.ARCHIVED.notTakingMembers()).isEqualTo("This club is archived, so it isn't taking members.");
        assertThat(ClubStatus.PENDING_APPROVAL.notTakingMembers()).isEqualTo("This club isn't taking members right now.");
        for (ClubStatus s : ClubStatus.values()) {
            assertThat(s.readOnly() + s.notTakingMembers()).doesNotContain(s.name());
        }
    }
}
