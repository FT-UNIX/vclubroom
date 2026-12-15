package pt.vclubroom.support.application;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.support.domain.Ticket;

/**
 * The issue a ticket becomes, and the comments reporters' replies become. What people wrote goes in a fenced block:
 * the tracker shows it as typed, so their text can't add links, images or mentions to the team's page.
 */
final class IssueText {

    private static final Pattern TILDES = Pattern.compile("~{3,}");

    /** How the team talks to the reporter (E17-S03), at the end of every issue. */
    static final String TEAM_NOTE = """

        ---
        To answer in the app, start a comment with `/reply`: other comments stay between the team. The reporter sees \
        the status: add `status/in-progress` or `status/waiting-on-reporter`, or close the issue (with \
        `resolution/wont-fix` or `resolution/duplicate` first to say why).
        """;

    private IssueText() {
    }

    static String title(Ticket t) {
        return t.ref() + " " + t.title();
    }

    static String body(Ticket t, UserSummary reporter, String publicUrl) {
        StringBuilder body = new StringBuilder();
        if (t.reporterId() == null) {                                   // E37-S06: from the sign-in page
            body.append("**").append(t.ref()).append("** · ").append(label(t)).append(" · sent from the sign-in page by someone who can't log in")
                .append("\n\nAnswer by email to `").append(t.contactEmail().replace("`", "'")).append("`: replies here don't reach them. ")
                .append("Check it's really them before restoring access (the support macro).\n\n");
            return body.append(verbatim(t.description())).append(TEAM_NOTE).toString();
        }
        body.append("**").append(t.ref()).append("** · ").append(label(t)).append(" · sent from the app by ")
            .append(reporter == null ? "a deleted account" : "%s (`%s`)".formatted(escape(reporter.displayName()), reporter.login()))
            .append("\n\n");
        if (t.pageUrl() != null) body.append("Page: ").append(publicUrl).append(urlSafe(pageForReport(t.pageUrl()))).append("\n");
        if (t.userAgent() != null) body.append("Browser: `").append(t.userAgent().replace("`", "'").replaceAll("\\s+", " ")).append("`\n");
        body.append("Reporter ID: `").append(t.reporterId()).append("`\n\n");
        return body.append(verbatim(t.description())).append(TEAM_NOTE).toString();
    }

    static String reply(UserSummary reporter, String text) {
        return (reporter == null ? "The reporter" : escape(reporter.displayName())) + " replied in the app:\n\n" + verbatim(text);
    }

    /** #1486 (SI-3): the query keys that say where on a page; every other one may be a key (token=, code=). */
    private static final List<String> KEPT_KEYS = List.of("tab", "q");

    /**
     * #1486 (SI-3), as the app's pageForReport: the page without what makes its address a key. The path, an invite's
     * token in it as "…", and only the tab and q query keys; nothing after a #. Also applied to pages stored before.
     */
    static String pageForReport(String page) {
        String withoutFragment = page.split("#", 2)[0];
        String[] parts = withoutFragment.split("\\?", 2);
        String invite = pt.vclubroom.shared.web.AppLinks.INVITE_PREFIX;
        String path = parts[0].replaceFirst("^" + java.util.regex.Pattern.quote(invite) + "[^/]+", invite + "…");
        // the code review: any other segment that looks like a key goes too (22+ URL-safe characters, not an id and not
        // a word address: a UUID or a lower-case slug like robot-lab-and-friends stays)
        path = java.util.Arrays.stream(path.split("/", -1)).map(s -> looksLikeAKey(s) ? "…" : s)
            .collect(java.util.stream.Collectors.joining("/"));
        if (parts.length < 2) {
            return path;
        }
        List<String> kept = new ArrayList<>();
        for (String key : KEPT_KEYS) {
            for (String pair : parts[1].split("&")) {
                String[] kv = pair.split("=", 2);
                if (kv[0].equals(key)) {
                    kept.add(pair);
                }
            }
        }
        return kept.isEmpty() ? path : path + "?" + String.join("&", kept);
    }

    private static final java.util.regex.Pattern URL_SAFE = java.util.regex.Pattern.compile("[A-Za-z0-9_-]{22,}");
    private static final java.util.regex.Pattern UUID_FORM =
        java.util.regex.Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
    private static final java.util.regex.Pattern SLUG = java.util.regex.Pattern.compile("[a-z0-9]+(-[a-z0-9]+)+");

    static boolean looksLikeAKey(String segment) {
        return URL_SAFE.matcher(segment).matches() && !UUID_FORM.matcher(segment).matches() && !SLUG.matcher(segment).matches();
    }

    /**
     * The page the ticket is about, outside the fence: anything a URL path doesn't need (spaces, new lines, brackets,
     * parentheses, @) is percent-encoded, so it can't become a link, an image or a mention on the team's page.
     */
    static String urlSafe(String path) {
        StringBuilder out = new StringBuilder();
        for (byte b : path.getBytes(StandardCharsets.UTF_8)) {
            char c = (char) (b & 0xff);
            if (c < 128 && (Character.isLetterOrDigit(c) || "-._~/?#=&%+,;:".indexOf(c) >= 0)) {
                out.append(c);
            } else {
                out.append('%').append(String.format("%02X", b & 0xff));
            }
        }
        return out.toString();
    }

    /** A display name outside the fence, as inline code: the tracker renders no link or mention inside it. */
    static String escape(String text) {
        return "`" + text.replace("`", "'").replaceAll("\\s+", " ") + "`";
    }

    /** A fence longer than any run of tildes in the text, so nothing in it can close the block. */
    static String verbatim(String text) {
        int longest = 2;
        Matcher m = TILDES.matcher(text);
        while (m.find()) longest = Math.max(longest, m.group().length());
        String fence = "~".repeat(longest + 1);
        return fence + "text\n" + text + "\n" + fence + "\n";
    }

    private static String label(Ticket t) {
        return switch (t.type()) {
            case BUG -> "Bug";
            case SUGGESTION -> "Suggestion";
            case QUESTION -> "Question";
            case ACCOUNT -> "Club or account problem";
            case REPORT -> "Report";
            case ACCESSIBILITY -> "Accessibility";
            case PRIVACY -> "Privacy or data request";
            case CANT_LOG_IN -> "Can't log in";
            case OTHER -> "Other";
        };
    }
}
