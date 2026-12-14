package pt.vclubroom.shared.security;

import java.util.Locale;

/** The parts of the API a token can be given access to (E20-S01): one read and one write scope each, e.g. forum:read. */
public enum ApiArea {

    PROFILE("Your profile, and the people directory",
        "See your name, picture, 42 login and status", "Change your profile and status"),
    CLUBS("Clubs: their spaces, channels, members, roles and invitations",
        "See the clubs you're in, their members, goals, emoji and badges",
        "Change clubs you manage, including members, roles, invites and goals; check in to goals as you"),
    FORUM("Posts, comments and reactions",
        "Read posts and comments in clubs and Community you can see, including other people's", "Post and comment as you"),
    CHAT("Chat messages",
        "Read messages in club channels and Community rooms you can see, including other people's",
        "Send messages as you in those channels"),
    EVENTS("Events, RSVPs and calendars", "See events and your RSVPs", "Create events you're allowed to, and RSVP as you"),
    NOTIFICATIONS("Notifications and their preferences", "See your notifications", "Mark them read"),
    SUPPORT("Support tickets", "See your Help & feedback requests", "Send and reply to requests as you"),
    MEDIA("Uploads", "See pictures and files you uploaded", "Upload pictures and files as you");

    private final String description;
    private final String readAccess;
    private final String writeAccess;

    /**
     * readAccess, writeAccess: what each scope lets an app do, in the consent screen's words (#1026, the design's MD-4
     * table), so the API docs say the same as the frontend's developer/scopes.ts.
     */
    ApiArea(String description, String readAccess, String writeAccess) {
        this.description = description;
        this.readAccess = readAccess;
        this.writeAccess = writeAccess;
    }

    public String readAccess() {
        return readAccess;
    }

    public String writeAccess() {
        return writeAccess;
    }

    public String description() {
        return description;
    }

    public String id() {
        return name().toLowerCase(Locale.ROOT);
    }

    public String read() {
        return id() + ":read";
    }

    public String write() {
        return id() + ":write";
    }
}
