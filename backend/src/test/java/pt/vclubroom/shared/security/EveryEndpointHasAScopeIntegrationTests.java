package pt.vclubroom.shared.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import pt.vclubroom.TestcontainersConfiguration;

/**
 * Every API endpoint is either public, kept from tokens on purpose, or in a scope's area (E20-S01): a new endpoint
 * fails here until someone decides which.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class EveryEndpointHasAScopeIntegrationTests {

    /** The endpoints tokens must not reach. */
    private static final Set<String> NOT_FOR_TOKENS_PREFIXES = Set.of("/api/admin/", "/api/auth/", "/api/me/calendar-feed", "/api/me/password", "/api/me/sign-in-methods", "/api/me/welcome-seen", "/api/me/update-card/", "/api/me/clubroom-name",
        "/api/me/two-factor", "/api/me/blocks", "/api/me/friends", "/api/me/friend-requests", "/api/conversations",
        "/api/conversation-messages", "/api/me/messaging", "/api/users/{userId}/can-message", "/api/me/admin-setup", "/api/me/email/confirmation",
        "/api/users/{userId}/friendship", "/api/users/{userId}/follow", "/api/me/follow", "/api/users/{userId}/look", "/api/me/look", "/api/me/picture", "/api/link-icons/", "/api/users/{userId}/pinned-community-post", "/api/me/pinned-community-post", "/api/me/activity-sharing", "/api/me/feed", "/api/me/tokens", "/api/me/confirm-identity", "/api/me/sessions", "/api/me/apps", "/api/me/authorized-apps", "/api/oauth/", "/api/community/", "/api/me/presence", "/api/me/status", "/api/presence", "/api/me/typing", "/api/channels/{channelId}/typing",
        "/api/clubs/{clubId}/archive", "/api/clubs/{clubId}/restore");   // archive-preview too (#1393)

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    RequestMappingHandlerMapping mappings;

    @Test
    void everyEndpointIsPublicOrKeptFromTokensOrInAnArea() {
        List<String> withoutScope = new ArrayList<>();
        mappings.getHandlerMethods().keySet().forEach(info -> {
            Set<RequestMethod> methods = info.getMethodsCondition().getMethods();
            for (String path : info.getPatternValues()) {
                if (!path.startsWith("/api/") || path.startsWith("/api/public/")
                    || NOT_FOR_TOKENS_PREFIXES.stream().anyMatch(path::startsWith)) {
                    continue;
                }
                for (RequestMethod method : methods.isEmpty() ? Set.of(RequestMethod.GET, RequestMethod.POST) : methods) {
                    if (ApiScopes.required(method.name(), path).isEmpty()) {
                        withoutScope.add(method + " " + path);
                    }
                }
            }
        });
        assertThat(withoutScope).isEmpty();
    }
}
