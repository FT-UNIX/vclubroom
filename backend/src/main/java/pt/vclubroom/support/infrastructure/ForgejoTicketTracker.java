package pt.vclubroom.support.infrastructure;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import pt.vclubroom.support.application.NewIssue;
import pt.vclubroom.support.application.ReporterReply;
import pt.vclubroom.support.application.TicketTracker;
import pt.vclubroom.support.application.TrackerChanges;
import pt.vclubroom.support.application.TrackerException;
import pt.vclubroom.support.domain.LinkedWork;

/**
 * Forgejo's REST API, as the bot account of scripts/tickets-setup.sh. Label IDs are looked up once and kept. Issues and
 * comments carry a hidden marker with their ticket's or message's ID: that is how a retry finds what was created after
 * all. The bot's own comments are flagged, so its copies of the reporters' replies are never read back as answers.
 * Linked work (E18-S03) is what a support issue depends on in the development repository, which the bot may only read.
 */
@Component
@ConditionalOnProperty(name = "app.support.tracker", havingValue = "forgejo")
class ForgejoTicketTracker implements TicketTracker {

    private static final int PAGE = 50;                               // Forgejo's largest page
    private static final ParameterizedTypeReference<List<Issue>> ISSUES = new ParameterizedTypeReference<>() { };
    private static final ParameterizedTypeReference<List<Comment>> COMMENTS = new ParameterizedTypeReference<>() { };
    private static final ParameterizedTypeReference<List<Label>> LABELS = new ParameterizedTypeReference<>() { };

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Issue(int number, String title, String body, String state, List<Label> labels, Milestone milestone, Repository repository) {

        List<String> labelNames() {
            return labels == null ? List.of() : labels.stream().map(Label::name).toList();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Milestone(String title, String state) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Repository(@JsonProperty("full_name") String fullName) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Comment(long id, String body, @JsonProperty("issue_url") String issueUrl, User user) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Label(long id, String name) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record User(String login) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    record Team(long id, String name) { }

    private static final ParameterizedTypeReference<List<Team>> TEAMS = new ParameterizedTypeReference<>() { };

    /** A login's answer, kept STAFF_FOR. */
    private record Staff(boolean staff, Instant until) { }

    /** How long a login's access is trusted before asking again (#1428). */
    static final Duration STAFF_FOR = Duration.ofMinutes(10);

    private final RestClient http;
    private final java.time.Clock clock;
    private static final Logger log = LoggerFactory.getLogger(ForgejoTicketTracker.class);
    private final String repo;                                        // "/repos/vclubroom/support"
    private final String development;                                 // "vclubroom/vclubroom"
    private final Map<String, Long> labelIds = new ConcurrentHashMap<>();
    private volatile String botLogin;
    private final Map<String, Staff> staff = new ConcurrentHashMap<>();
    private final String organisation;
    private final String staffTeam;
    private volatile Long staffTeamId;

    ForgejoTicketTracker(ForgejoProperties properties) {                // tests: the system clock
        this(properties, java.time.Clock.systemUTC());
    }

    @org.springframework.beans.factory.annotation.Autowired
    ForgejoTicketTracker(ForgejoProperties properties, java.time.Clock clock) {
        this.clock = clock;
        JdkClientHttpRequestFactory requests = new JdkClientHttpRequestFactory(
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build());
        requests.setReadTimeout(Duration.ofSeconds(10));               // never let the tracker hold the job up
        this.http = RestClient.builder()
            .baseUrl(properties.url().replaceAll("/+$", "") + "/api/v1")
            .defaultHeader(HttpHeaders.AUTHORIZATION, "token " + properties.token())
            .requestFactory(requests)
            .build();
        this.repo = "/repos/" + properties.repository();
        this.development = properties.development();
        this.organisation = properties.organisation();
        this.staffTeam = properties.staffTeam();
    }

    /** #1486 (SI-3): the repository's visibility, as Forgejo answers GET /repos/{repo}. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    record Visibility(@JsonProperty("private") boolean isPrivate) { }

    private volatile Instant privateUntil = Instant.MIN;

    /**
     * #1486 (SI-3): issues carry names, logins, browsers, pages and contact emails, so they go to a private repository
     * only. Asked at most hourly; a public one stops the run (a TrackerException, retried later) and is logged as an error.
     */
    private void requirePrivate() {
        if (clock.instant().isBefore(privateUntil)) {
            return;
        }
        Visibility visibility = http.get().uri(repo).retrieve().body(Visibility.class);
        if (visibility == null || !visibility.isPrivate()) {
            log.error("The support repository {} is public: no ticket goes to it until it is private (#1486)", repo);
            throw new TrackerException("The support repository " + repo + " is public, so no ticket goes to it.", null);
        }
        privateUntil = clock.instant().plus(Duration.ofHours(1));
    }

    @Override
    public int createIssue(NewIssue issue) {
        String marker = "<!-- vclubroom-ticket:" + issue.ticketId() + " -->";
        return call(() -> {
            requirePrivate();
            if (issue.retry()) {
                // The newest issues the bot created: a retry comes within the hour after its failed attempt.
                for (Issue existing : http.get().uri(repo + "/issues?state=all&type=issues&created_by={bot}&limit=" + PAGE, bot())
                        .retrieve().body(ISSUES)) {
                    if (existing.body() != null && existing.body().contains(marker)) {
                        return existing.number();
                    }
                }
            }
            return http.post().uri(repo + "/issues")
                .body(Map.of("title", issue.title(), "body", issue.body() + "\n" + marker,
                    "labels", List.of(labelId(ForgejoLabels.type(issue.type())), labelId(ForgejoLabels.FROM_APP))))
                .retrieve().body(Issue.class).number();
        });
    }

    @Override
    public long addReporterReply(int issue, ReporterReply reply) {
        String marker = "<!-- vclubroom-message:" + reply.messageId() + " -->";
        return call(() -> {
            requirePrivate();
            Long id = null;
            if (reply.retry()) {
                id = pages(repo + "/issues/" + issue + "/comments?", COMMENTS).stream()
                    .filter(c -> c.body() != null && c.body().contains(marker)).map(Comment::id).findFirst().orElse(null);
            }
            if (id == null) {
                id = http.post().uri(repo + "/issues/{issue}/comments", issue)
                    .body(Map.of("body", reply.body() + "\n" + marker)).retrieve().body(Comment.class).id();
            }
            // They answered, so the team no longer waits for them. Removing a label the issue doesn't have changes nothing.
            http.delete().uri(repo + "/issues/{issue}/labels/{label}", issue, labelId(ForgejoLabels.WAITING))
                .retrieve().toBodilessEntity();
            return id;
        });
    }

    @Override
    public TrackerChanges changesSince(Instant since) {
        String from = since.truncatedTo(ChronoUnit.SECONDS).toString();
        return call(() -> {
            String bot = bot();
            List<TrackerChanges.Issue> issues = pages(repo + "/issues?state=all&type=issues&since=" + from + "&", ISSUES).stream()
                .map(i -> new TrackerChanges.Issue(i.number(), ForgejoLabels.status("open".equals(i.state()), i.labelNames()),
                    linkedWork(i.number())))
                .toList();
            List<TrackerChanges.Comment> comments = pages(repo + "/issues/comments?since=" + from + "&", COMMENTS).stream()
                .map(c -> new TrackerChanges.Comment(c.id(), issueNumber(c.issueUrl()), c.user() != null && bot.equals(c.user().login()),
                    c.user() == null ? null : c.user().login(), c.body()))
                .toList();
            List<LinkedWork> work = pages("/repos/" + development + "/issues?state=all&type=issues&since=" + from + "&", ISSUES)
                .stream().map(ForgejoTicketTracker::work).toList();
            return new TrackerChanges(issues, comments, work);
        });
    }

    /**
     * #1428: the support team is the members of the organisation's staff team (owner's choice B), asked once per
     * login every 10 minutes. Forgejo shows a team's members only to its members, so the bot is one (tickets-setup.sh
     * gives the team write on the support repository only, as the bot had), and its token reads organisations. A 403
     * or a missing team is the setup's fault, not the person's: nobody counts and the sync stops until it's fixed.
     */
    @Override
    public boolean isStaff(String login) {
        if (login == null || login.isBlank()) {
            return false;
        }
        Instant now = clock.instant();
        Staff known = staff.get(login);
        if (known != null && now.isBefore(known.until())) {
            return known.staff();
        }
        long team = staffTeam();
        boolean member = call(() -> {
            try {
                http.get().uri("/teams/{team}/members/{login}", team, login).retrieve().toBodilessEntity();
                return true;
            } catch (RestClientResponseException e) {
                if (e.getStatusCode().value() == 404) {                 // not in the team, or no such user: unless the team is gone
                    teamStillThere(team);
                    return false;
                }
                if (e.getStatusCode().value() == 403) {
                    throw setup("can't see the members of the team " + staffTeam, e);
                }
                throw e;
            }
        });
        staff.put(login, new Staff(member, now.plus(STAFF_FOR)));
        return member;
    }

    /** The staff team's id, looked up once by its name. */
    private long staffTeam() {
        Long known = staffTeamId;
        if (known != null) {
            return known;
        }
        long id = call(() -> {
            try {
                List<Team> teams = http.get().uri("/orgs/{org}/teams?limit=" + PAGE, organisation).retrieve().body(TEAMS);
                return (teams == null ? List.<Team>of() : teams).stream().filter(t -> staffTeam.equals(t.name())).findFirst()
                    .map(Team::id).orElseThrow(() -> setup("finds no team " + staffTeam + " in " + organisation, null));
            } catch (RestClientResponseException e) {
                if (e.getStatusCode().value() == 403 || e.getStatusCode().value() == 404) {
                    throw setup("can't list the teams of " + organisation, e);
                }
                throw e;
            }
        });
        staffTeamId = id;
        return id;
    }

    /** A team deleted (or recreated under a new id) answers 404 too: then nobody counts until it's looked up again. */
    private void teamStillThere(long team) {
        try {
            http.get().uri("/teams/{team}", team).retrieve().toBodilessEntity();
        } catch (RestClientResponseException e) {
            if (e.getStatusCode().value() == 404 || e.getStatusCode().value() == 403) {
                staffTeamId = null;
                throw setup("can't find the team " + staffTeam + " it was in", e);
            }
            throw e;
        }
    }

    private TrackerException setup(String problem, Exception cause) {
        return new TrackerException("The tracker's account " + problem + ": rerun scripts/tickets-setup.sh, which puts it in "
            + "the team and gives its token read:organization", cause);
    }

    /** The development issues a support issue depends on; dependencies elsewhere aren't shown to reporters. */
    private List<LinkedWork> linkedWork(int issue) {
        return http.get().uri(repo + "/issues/{issue}/dependencies", issue).retrieve().body(ISSUES).stream()
            .filter(d -> d.repository() != null && development.equals(d.repository().fullName()))
            .map(ForgejoTicketTracker::work).toList();
    }

    private static LinkedWork work(Issue i) {
        boolean released = i.milestone() != null && "closed".equals(i.milestone().state());
        return new LinkedWork(i.number(), i.title(), ForgejoLabels.work("open".equals(i.state()), i.labelNames()),
            i.milestone() == null ? null : i.milestone().title(), released);
    }

    /** ".../repos/vclubroom/support/issues/12" → 12. */
    private static int issueNumber(String issueUrl) {
        return Integer.parseInt(issueUrl.substring(issueUrl.lastIndexOf('/') + 1));
    }

    /** Every page of a list; uri ends with "?" or "&". */
    private <T> List<T> pages(String uri, ParameterizedTypeReference<List<T>> type) {
        List<T> all = new ArrayList<>();
        for (int page = 1; ; page++) {
            List<T> batch = http.get().uri(uri + "limit=" + PAGE + "&page=" + page).retrieve().body(type);
            all.addAll(batch);
            if (batch.size() < PAGE) {
                return all;
            }
        }
    }

    private String bot() {
        if (botLogin == null) {
            botLogin = http.get().uri("/user").retrieve().body(User.class).login();
        }
        return botLogin;
    }

    private long labelId(String name) {
        if (!labelIds.containsKey(name)) {
            pages(repo + "/labels?", LABELS).forEach(l -> labelIds.put(l.name(), l.id()));
        }
        Long id = labelIds.get(name);
        if (id == null) {
            throw new TrackerException("Label " + name + " is missing in " + repo.substring(7) + ": run scripts/tickets-setup.sh", null, true);
        }
        return id;
    }

    private interface Call<T> {
        T run();
    }

    private static <T> T call(Call<T> call) {
        try {
            return call.run();
        } catch (RestClientResponseException e) {
            int code = e.getStatusCode().value();                  // #1200: 400/404/422 are about this item, not Forgejo
            throw new TrackerException("Forgejo answered " + code + " " + e.getStatusText(), e, code == 400 || code == 404 || code == 422);
        } catch (RestClientException e) {
            throw new TrackerException("Forgejo unreachable: " + e.getMessage(), e);
        }
    }
}
