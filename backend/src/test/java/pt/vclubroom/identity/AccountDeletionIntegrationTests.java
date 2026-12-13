package pt.vclubroom.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;

/** #1226 (U-93 A, DL-8): an admin turns an account into a "Deleted account" placeholder, by hand. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class AccountDeletionIntegrationTests {

    private static final UUID ADMIN = UUID.randomUUID();

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    JdbcTemplate jdbc;

    private ResultActions as(UUID who, boolean admin, MockHttpServletRequestBuilder request, String body) throws Exception {
        return mvc.perform(request.with(user(who, admin)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private User local(PlatformRole role) {
        String login = "del" + TestRequests.suffix();
        return users.save(User.createLocal(login, "Rita " + login, login + "@example.test", "{noop}x-password-1", role, Instant.now()));
    }

    private ResultActions delete(UUID id, String name) throws Exception {
        return as(ADMIN, true, post("/api/admin/users/{id}/delete", id), "{\"confirmName\":\"" + name + "\",\"reason\":\"asked by email\"}");
    }

    @Test
    void aDeletedAccountKeepsOnlyItsPlaceholderAndItsNameStaysReserved() throws Exception {
        User rita = local(PlatformRole.USER);
        UUID id = rita.id();
        jdbc.update("insert into identity.password_resets (token_hash, user_id, expires_at, created_at) values (?, ?, now() + interval '1 hour', now())",
            "h" + TestRequests.suffix(), id);

        delete(id, "someone-else").andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("CONFIRMATION_MISMATCH"));
        as(ADMIN, true, post("/api/admin/users/{id}/delete", id), "{\"confirmName\":\"" + rita.handle() + "\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("REASON_REQUIRED"));
        delete(id, "@" + rita.handle()).andExpect(status().isNoContent());

        Map<String, Object> row = jdbc.queryForMap("select * from identity.users where id = ?", id);
        assertThat(row.get("status")).isEqualTo("DELETED");
        assertThat(row.get("display_name")).isEqualTo("Deleted account");
        assertThat(row.get("deleted_at")).isNotNull();
        assertThat((String) row.get("login")).startsWith("deleted-").isEqualTo(row.get("handle"));
        assertThat(row.get("email")).isNull();
        assertThat(row.get("password_hash")).isNull();
        assertThat(jdbc.queryForObject("select count(*) from identity.password_resets where user_id = ?", Integer.class, id)).isZero();
        assertThat(jdbc.queryForObject("""
            select count(*) from audit.entries where action = 'USER_DELETED' and target_id = ? and target_label = 'Deleted account'""",
            Integer.class, id.toString())).isEqualTo(1);

        Instant until = jdbc.queryForObject("select until from identity.retired_handles where handle = ?", java.sql.Timestamp.class,
            rita.handle().toLowerCase()).toInstant();
        assertThat(until).isBetween(Instant.now().plus(Duration.ofDays(89)), Instant.now().plus(Duration.ofDays(91)));   // U-95 A
        User other = local(PlatformRole.USER);
        as(other.id(), false, put("/api/me/clubroom-name"), "{\"handle\":\"" + rita.handle() + "\"}")
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("HANDLE_TAKEN"));

        delete(id, rita.handle()).andExpect(jsonPath("$.code").value("ACCOUNT_DELETED"));
        as(ADMIN, true, patch("/api/admin/users/{id}", id), "{\"status\":\"ACTIVE\"}")
            .andExpect(jsonPath("$.code").value("ACCOUNT_DELETED"));
    }

    @Test
    void anAdminOrYourselfCantBeDeletedThisWay() throws Exception {
        User admin = local(PlatformRole.ADMIN);
        delete(admin.id(), admin.handle()).andExpect(jsonPath("$.code").value("ACCOUNT_IS_ADMIN"));
        as(admin.id(), true, post("/api/admin/users/{id}/delete", admin.id()),
            "{\"confirmName\":\"" + admin.handle() + "\",\"reason\":\"x\"}").andExpect(jsonPath("$.code").value("CANNOT_CHANGE_SELF"));
        User someone = local(PlatformRole.USER);
        as(ADMIN, true, patch("/api/admin/users/{id}", someone.id()), "{\"status\":\"DELETED\",\"reason\":\"x\"}")
            .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("STATUS_INVALID"));
    }
}
