package pt.vclubroom.social.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import pt.vclubroom.shared.error.InvalidRequestException;

/** Profile link addresses (E42-S03): typed without a scheme they become https://; other schemes are still refused. */
class ProfileLinkAddressTests {

    @Test
    void anAddressWithoutASchemeGetsHttps() {
        assertThat(ProfileLookService.withScheme("github.com/ensui-dev")).isEqualTo("https://github.com/ensui-dev");
        assertThat(ProfileLookService.withScheme("//example.org/x")).isEqualTo("https://example.org/x");
        assertThat(ProfileLookService.withScheme("https://a.example")).isEqualTo("https://a.example");
        assertThat(ProfileLookService.withScheme("github.com:443/you")).isEqualTo("https://github.com:443/you");
        assertThat(ProfileLookService.validLink(new ProfileLook.Link(null, " www.example.org ")).url()).isEqualTo("https://www.example.org");
    }

    @Test
    void otherSchemesAreStillRefused() {
        assertThatThrownBy(() -> ProfileLookService.validLink(new ProfileLook.Link(null, "http://example.org"))).isInstanceOf(InvalidRequestException.class);
        assertThatThrownBy(() -> ProfileLookService.validLink(new ProfileLook.Link(null, "javascript:alert(1)"))).isInstanceOf(InvalidRequestException.class);
    }
}
