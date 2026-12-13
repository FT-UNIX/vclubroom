package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** #1188 (SD-1): how "Your sessions" names a browser and where it was. */
class DevicesTests {

    @Test
    void browsersAreNamedByWhatPeopleCallThem() {
        assertThat(Devices.describe("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"))
            .isEqualTo("Chrome on a Mac");
        assertThat(Devices.describe("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"))
            .isEqualTo("Safari on an iPhone");
        assertThat(Devices.describe("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).isEqualTo("Firefox on Linux");
        assertThat(Devices.describe(null)).isEqualTo("A browser");
        assertThat(Devices.describe("curl/8.11")).isEqualTo("A browser");
    }
}
