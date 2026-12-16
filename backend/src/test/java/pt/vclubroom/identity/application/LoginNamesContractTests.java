package pt.vclubroom.identity.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * #597 C2: the login throttle's key for a typed name is the same in both backends (the Rust backend's tests read the
 * same file), so a pause one makes is a pause for the other.
 */
class LoginNamesContractTests {

    @Test
    void aTypedNameIsKeyedAsTheRustBackendKeysIt() throws Exception {
        JsonNode vector = new ObjectMapper().readTree(Files.readString(Path.of("..", "backend-rs", "contracts", "login-names.json")));
        for (JsonNode name : vector.get("names")) {
            String typed = name.get("typed").asString();
            assertThat(LoginThrottle.normalized(typed)).as(typed).isEqualTo(name.get("normalized").asString());
            assertThat(LoginThrottle.nameSubject(typed)).as(typed).isEqualTo(name.get("subject").asString());
        }
    }
}
