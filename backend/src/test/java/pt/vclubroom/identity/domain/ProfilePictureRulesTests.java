package pt.vclubroom.identity.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import pt.vclubroom.identity.api.PlatformRole;

/** E42-S01: linking 42 brings its picture only to people who never chose one; unlinking takes it away. */
class ProfilePictureRulesTests {

    private static final Instant NOW = Instant.parse("2026-12-07T15:00:00Z");

    private static FortyTwoProfile fortyTwo(String picture) {
        return new FortyTwoProfile(42L, "linked", null, "Linked", picture, 2024, "march", false, false, List.of("Lisboa"), List.of());
    }

    private static User local() {
        return User.createLocal("local" + UUID.randomUUID().toString().substring(0, 6), "Local", "l@example.org", "hash", PlatformRole.USER, NOW);
    }

    @Test
    void neverChoseThenLinkingFortyTwoShowsItsPicture() {
        User u = local();
        assertThat(u.avatarSource()).isEqualTo("INITIALS");
        assertThat(u.avatarUrl()).isNull();
        u.linkFortyTwo(fortyTwo("https://cdn.intra.42.fr/p.jpg"), NOW);
        assertThat(u.avatarSource()).isEqualTo("FORTY_TWO");
        assertThat(u.avatarUrl()).isEqualTo("https://cdn.intra.42.fr/p.jpg");
        u.unlinkFortyTwo(NOW);                                                       // the password stays
        assertThat(u.avatarUrl()).isNull();
        assertThat(u.ftAvatarUrl()).isNull();
    }

    @Test
    void aChoiceMadeBeforeLinkingIsKept() {
        User u = local();
        u.choosePicture("INITIALS", NOW);
        u.linkFortyTwo(fortyTwo("https://cdn.intra.42.fr/p.jpg"), NOW);
        assertThat(u.avatarUrl()).isNull();
        assertThat(u.ftAvatarUrl()).isEqualTo("https://cdn.intra.42.fr/p.jpg");

        User uploaded = local();
        UUID media = UUID.randomUUID();
        assertThat(uploaded.uploadPicture(media, "https://media/p.png", NOW)).isNull();
        uploaded.linkFortyTwo(fortyTwo("https://cdn.intra.42.fr/p.jpg"), NOW);
        assertThat(uploaded.avatarUrl()).isEqualTo("https://media/p.png");
        assertThat(uploaded.uploadPicture(UUID.randomUUID(), "https://media/q.png", NOW)).isEqualTo(media);   // the one to delete
    }
}
