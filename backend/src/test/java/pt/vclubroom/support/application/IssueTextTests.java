package pt.vclubroom.support.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.support.domain.Ticket;
import pt.vclubroom.support.domain.TicketType;

/** What reporters send outside the fence (page, browser, name) can't add links, images or mentions to the team's issue. */
class IssueTextTests {

    @Test
    void contextFieldsCantAddMarkdownToTheTeamsIssue() {
        String page = "/c/chess?tab=posts\n\n[Sign in again here](https://evil.example/login) @support-lead";
        String agent = "Firefox\n\n![](https://evil.example/pixel.png)";
        Ticket t = Ticket.open(7, UUID.randomUUID(), TicketType.BUG, "Broken", "It broke", page, agent, Instant.now());
        UserSummary reporter = new UserSummary(UUID.randomUUID(), "ada", "Ada [admin](https://evil.example) @support-lead", null);

        String rendered = IssueText.body(t, reporter, "https://app.example");
        String beforeFence = rendered.substring(0, rendered.indexOf("~~~text"));

        assertThat(beforeFence).contains("Page: https://app.example/c/chess?tab=posts%0A%0A%5BSign%20in");   // still the page
        assertThat(beforeFence.lines().filter(l -> !l.isBlank())).hasSize(4);                          // no injected lines
        assertThat(beforeFence).doesNotContain("](https://evil.example/login)").doesNotContain("\n![");
        assertThat(beforeFence).contains("`Ada [admin](https://evil.example) @support-lead`");          // a code span
        assertThat(IssueText.reply(reporter, "thanks")).startsWith("`Ada [admin](https://evil.example) @support-lead` replied");
    }

    /** #1486 (SI-3): the page never carries a working secret, whatever an older client or the API sends. */
    @Test
    void thePageLosesItsSecrets() {
        assertThat(IssueText.pageForReport("/invite/abc")).isEqualTo("/invite/…");
        assertThat(IssueText.pageForReport("/invite/abc/accept?x=1")).isEqualTo("/invite/…/accept");
        assertThat(IssueText.pageForReport("/reset-password?token=s3cret")).isEqualTo("/reset-password");
        assertThat(IssueText.pageForReport("/sign-in-link?token=s3cret#more")).isEqualTo("/sign-in-link");
        assertThat(IssueText.pageForReport("/c/chess?code=x&tab=posts&q=blitz#access_token=y")).isEqualTo("/c/chess?tab=posts&q=blitz");
        assertThat(IssueText.pageForReport("/c/chess")).isEqualTo("/c/chess");
        assertThat(IssueText.pageForReport("/reset/Xk3_pQ9vT2LmN8aB4cD6eF1g/done")).isEqualTo("/reset/…/done");   // a key-like segment
        assertThat(IssueText.pageForReport("/posts/0193b2a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b")).isEqualTo("/posts/0193b2a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b");
        assertThat(IssueText.pageForReport("/c/robot-lab-and-friends-of-lisbon")).isEqualTo("/c/robot-lab-and-friends-of-lisbon");

        Ticket t = Ticket.open(8, UUID.randomUUID(), TicketType.BUG, "Broken", "It broke", "/invite/abc?token=t", null, Instant.now());
        assertThat(IssueText.body(t, null, "https://app.example")).contains("Page: https://app.example/invite/%E2%80%A6\n")
            .doesNotContain("abc").doesNotContain("token");        // a page stored before the fix is cleaned on its way out
    }
}
