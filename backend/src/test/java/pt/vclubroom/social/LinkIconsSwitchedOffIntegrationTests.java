package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import pt.vclubroom.TestRequests;
import pt.vclubroom.TestcontainersConfiguration;
import pt.vclubroom.identity.api.PlatformRole;
import pt.vclubroom.identity.domain.User;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.social.application.LinkIcons;

/**
 * E61-S07: with app.social.link-icons-fetch=false (backend-rs's media role fetches icons, the only container with a way
 * out), saving links still queues their hosts, but this backend fetches nothing, on save or in its job, and prunes nothing.
 */
@SpringBootTest(properties = {"app.social.link-icons-fetch=false", "app.social.link-icons-fetch-on-save=true"})
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class LinkIconsSwitchedOffIntegrationTests {

    @Autowired
    MockMvc mvc;

    @Autowired
    UserRepository users;

    @Autowired
    LinkIcons icons;

    @Autowired
    JdbcTemplate jdbc;

    @MockitoBean
    LinkIcons.Fetcher fetcher;

    @Test
    void savedLinksAreQueuedButNeverFetchedHere() throws Exception {
        String login = "lo-" + TestRequests.suffix();
        User ana = users.save(User.createLocal(login, "Ana", login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        String host = "queued-" + login + ".example";
        String orphan = "orphan-" + login + ".example";
        jdbc.update("insert into social.link_icons (host, next_check_at) values (?, now())", orphan);
        mvc.perform(put("/api/me/look").with(user(ana.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"links\":[{\"url\":\"https://" + host + "/me\"}]}"))
            .andExpect(status().isOk());

        icons.fetchDue();
        icons.prune();

        verify(fetcher, never()).fetch(anyString());
        assertThat(jdbc.queryForObject("select count(*) from social.link_icons where host in (?, ?) and checked_at is null",
            Integer.class, host, orphan)).isEqualTo(2);
    }
}
