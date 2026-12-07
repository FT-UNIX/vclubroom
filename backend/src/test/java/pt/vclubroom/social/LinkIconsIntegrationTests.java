package pt.vclubroom.social;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static pt.vclubroom.TestRequests.user;
import static pt.vclubroom.TestRequests.xsrf;

import java.time.Instant;
import java.util.Optional;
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

/** Link icons (E42-S04): saving links queues their hosts, the job fetches them, and the app serves them. */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class LinkIconsIntegrationTests {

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
    void savedLinksGetTheirIconsAndFailuresWaitAWeek() throws Exception {
        String login = "li-" + TestRequests.suffix();
        User ana = users.save(User.createLocal(login, "Ana", login + "@example.test", "{noop}x", PlatformRole.USER, Instant.now()));
        String good = "good-" + login + ".example";
        String bad = "bad-" + login + ".example";
        jdbc.update("update social.link_icons set next_check_at = now() + interval '1 day'");                 // only ours are due
        mvc.perform(put("/api/me/look").with(user(ana.id(), false)).with(xsrf(mvc)).contentType(MediaType.APPLICATION_JSON)
            .content("{\"links\":[{\"url\":\"https://" + good.toUpperCase() + "/me\"},{\"url\":\"https://" + bad + "/x\"}]}"))
            .andExpect(status().isOk());
        mvc.perform(get("/api/link-icons/{host}", good).with(user(ana.id(), false))).andExpect(status().isNotFound());

        when(fetcher.fetch(anyString())).thenReturn(Optional.empty());
        when(fetcher.fetch(good)).thenReturn(Optional.of(new LinkIcons.Icon(new byte[] {1}, new byte[] {2})));
        icons.fetchDue();

        mvc.perform(get("/api/link-icons/{host}", good).with(user(ana.id(), false)))
            .andExpect(status().isOk()).andExpect(content().contentType(MediaType.IMAGE_PNG)).andExpect(content().bytes(new byte[] {1}));
        mvc.perform(get("/api/link-icons/{host}", good).param("size", "64").with(user(ana.id(), false))).andExpect(content().bytes(new byte[] {2}));
        mvc.perform(get("/api/link-icons/{host}", bad).with(user(ana.id(), false))).andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("select next_check_at > now() + interval '6 days' from social.link_icons where host = ?", Boolean.class, bad)).isTrue();

        icons.fetchDue();                                                                          // nothing due: no fetch
        verify(fetcher, never()).fetch("other.example");
    }
}
