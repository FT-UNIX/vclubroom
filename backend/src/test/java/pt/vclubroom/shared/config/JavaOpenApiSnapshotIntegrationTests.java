package pt.vclubroom.shared.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestcontainersConfiguration;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The API as Java serves it, committed for the Rust backend (E61-S04): backend-rs/routes/java-openapi.json. The route
 * inventory (backend-rs/routes.toml) and the contract harness's schema checks read it, so a route or a field added
 * here can't slip past either of them. When this fails because the API changed on purpose, regenerate the snapshot:
 *
 * <pre>UPDATE_OPENAPI_SNAPSHOT=1 ./mvnw test -Dtest=JavaOpenApiSnapshotIntegrationTests</pre>
 *
 * Only the paths and the schemas are kept: the prose (rate limits, the introduction) changes without changing the API.
 * The admin endpoints are in it: only the prod profile leaves them out of the published document.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class JavaOpenApiSnapshotIntegrationTests {

    static final Path SNAPSHOT = Path.of("..", "backend-rs", "routes", "java-openapi.json");

    private static final JsonMapper JSON = JsonMapper.builder()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
        .build();

    @Autowired
    MockMvc mvc;

    @Test
    void theSnapshotIsTheLiveDocument() throws Exception {
        String live = mvc.perform(get("/v3/api-docs")).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String rendered = render(JSON.readTree(live));
        if (System.getenv("UPDATE_OPENAPI_SNAPSHOT") != null) {
            Files.createDirectories(SNAPSHOT.getParent());
            Files.writeString(SNAPSHOT, rendered);
        }
        assertThat(SNAPSHOT).as("backend-rs/routes/java-openapi.json: run UPDATE_OPENAPI_SNAPSHOT=1 ./mvnw test "
            + "-Dtest=JavaOpenApiSnapshotIntegrationTests, then account for new routes in backend-rs/routes.toml").exists();
        assertThat(Files.readString(SNAPSHOT))
            .as("The API changed: run UPDATE_OPENAPI_SNAPSHOT=1 ./mvnw test -Dtest=JavaOpenApiSnapshotIntegrationTests, "
                + "then account for new routes in backend-rs/routes.toml")
            .isEqualTo(rendered);
    }

    /** The paths and the schemas, keys sorted at every level, so the file diffs well and only changes with the API. */
    private static String render(JsonNode document) throws Exception {
        ObjectNode kept = JSON.createObjectNode();
        kept.set("openapi", document.get("openapi"));
        kept.set("paths", document.get("paths"));
        kept.set("components", document.get("components"));
        // Trees keep insertion order; a round trip through a map sorts every level.
        Object plain = JSON.treeToValue(kept, Object.class);
        return JSON.writeValueAsString(plain) + "\n";
    }
}
