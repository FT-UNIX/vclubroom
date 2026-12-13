package pt.vclubroom.notification.domain;

/** Every kind of notification, with its defaults (R-15): in-app on for all, email for what matters most. */
public enum NotificationType {
    CLUB_CREATION_SUBMITTED(true, false),
    CLUB_APPROVED(true, true),
    CLUB_REJECTED(true, true),
    CLUB_ARCHIVED(true, true),
    CLUB_REVIVAL_REQUESTED(true, false),
    CLUB_REVIVED(true, true),
    JOIN_REQUEST_RECEIVED(true, false),
    JOIN_REQUEST_DECIDED(true, true),
    OWNERSHIP_INVITATION_RECEIVED(true, true),
    OWNERSHIP_CHANGED(true, false),
    NEW_POST(true, false),
    NEW_COMMENT(true, false),
    NEW_REPLY(true, false),
    EVENT_SCHEDULED(true, false),
    EVENT_UPDATED(true, false),
    EVENT_CANCELLED(true, true),
    EVENT_REMINDER(true, true),
    SUPPORT_TICKET_RECEIVED(false, true),       // E17: about your own tickets, in support emails (EmailDispatchJob)
    SUPPORT_TICKET_REPLIED(true, true),
    SUPPORT_TICKET_UPDATED(true, false),
    SUPPORT_TICKET_CLOSED(true, true),
    ACCESS_TOKEN_EXPIRING(true, true),          // E20: a personal access token expires within a week
    TWO_FACTOR_RESET(true, true),               // E23: an administrator reset your second factor (not in the form)
    SIGN_IN_METHOD_CHANGED(true, true),         // E37-S01: 42 linked or unlinked, a password set, changed or removed
    PASSWORD_RESET_LINK(false, true),           // E37-S03: the "Forgot password?" link, by email only
    SIGN_IN_LINK(false, true),                  // E37-S06: an admin's one-time sign-in link, by email only
    ACCESS_RESTORED(true, true),                // E37-S06: an admin restored your access
    ACCOUNT_MERGED(true, true),                 // E37-S04: an admin merged another account of yours into this one
    CLUBROOM_NAME_ASSIGNED(true, true),         // U-15: 42 logins were hidden, so your Clubroom name was made up
    FT_LOGIN_SHOWN_AGAIN(true, false),          // U-15: 42 logins show for everyone again
    FT_LOGIN_HIDDEN_BY_ADMIN(true, true),       // U-15: an admin hid your 42 login
    FT_LOGIN_SHOWN_BY_ADMIN(true, false),       // U-15: an admin made your 42 login visible again
    PROFILE_PICTURE_REMOVED(true, true),        // E42-S02: an admin removed your profile picture after a report
    TWO_FACTOR_LOCKOUTS(true, true),            // #376, admins: an account's code checks locked 3 times in a day
    REPORT_RECEIVED(true, false),               // E25: a report for the club's moderators, or for admins
    REPORT_HANDLED(true, false),                // E25: a report you made was handled
    FRIEND_REQUEST_RECEIVED(true, false),       // E26: someone asks to be your friend
    FRIEND_REQUEST_ACCEPTED(true, false),       // E26: someone accepted your friend request
    NEW_DIRECT_MESSAGE(true, false),            // E27: once per conversation until read; never quotes the message
    DIRECT_MESSAGE_MENTION(true, false),        // E38-S03: someone mentioned you in a group conversation (mutable on its own)
    COMMUNITY_CONTENT_REMOVED(true, false),     // E32-S03: a moderator removed your community post or message
    COMMUNITY_RULES_UPDATED(true, false),       // E42-S10: an admin published new community rules and told everyone
    GOAL_DUE_SOON(true, false),                 // E36-S02: an item of a goal you joined is due tomorrow
    EVENT_HOST_CHANGED(true, true),             // #1215 (MO-4): you now host an event its host can't (sent by Rust)
    GROUP_INVITED(true, false),                 // #1203 (PF-2): someone asks you back into a group you left
    GROUP_REMOVED(true, false),                 // #1203: whoever started a group removed you (never says who)
    FORTY_TWO_APP_REJECTED(true, true),         // #1363, admins: 42 refuses Clubroom's app (its secret); locked, never pushed
    EMAIL_CONFIRMATION_LINK(false, true),       // #1338 (AE-1): the link to confirm an address, by email only
    EMAIL_ADDRESS_IN_USE(false, true);          // #1338 (AE-2): someone tried to use your address, by email only

    private final boolean defaultInApp;
    private final boolean defaultEmail;

    NotificationType(boolean defaultInApp, boolean defaultEmail) {
        this.defaultInApp = defaultInApp;
        this.defaultEmail = defaultEmail;
    }

    public boolean defaultInApp() { return defaultInApp; }
    public boolean defaultEmail() { return defaultEmail; }

    /** The areas of the preferences form (E34-S05), each switched on or off at once. */
    public enum Group { CLUBS, EVENTS, MESSAGES, GOALS, PEOPLE, ACCOUNT }

    /** Which area a type belongs to, by its name, so new types land in the right area without a list to keep. */
    public Group group() {
        String n = name();
        if (n.startsWith("EVENT_")) return Group.EVENTS;
        if (n.startsWith("GOAL_")) return Group.GOALS;
        if (n.equals("NEW_DIRECT_MESSAGE") || n.equals("DIRECT_MESSAGE_MENTION") || n.equals("GROUP_INVITED")
            || n.equals("GROUP_REMOVED")) return Group.MESSAGES;
        if (n.startsWith("FRIEND_") || n.startsWith("COMMUNITY_")) return Group.PEOPLE;
        if (n.startsWith("SUPPORT_") || n.startsWith("ACCESS_TOKEN_") || n.startsWith("TWO_FACTOR_")
            || n.startsWith("SIGN_IN_") || n.startsWith("PASSWORD_") || n.startsWith("ACCESS_RESTORED")
            || n.startsWith("CLUBROOM_NAME_") || n.startsWith("FT_LOGIN_")
            || n.equals("ACCOUNT_MERGED") || n.equals("PROFILE_PICTURE_REMOVED")
            || n.startsWith("FORTY_TWO_APP_") || n.startsWith("EMAIL_")) return Group.ACCOUNT;   // #1363, #1338: locked, never in the form
        return Group.CLUBS;              // clubs, joining, ownership, forum posts, reports
    }

    /** A security alert, always sent in-app and by email: not in the form, and no switch or stored choice turns it off. */
    public boolean locked() { return this == TWO_FACTOR_RESET || this == SIGN_IN_METHOD_CHANGED || this == PASSWORD_RESET_LINK
        || this == SIGN_IN_LINK || this == ACCESS_RESTORED || this == ACCOUNT_MERGED
        || this == EMAIL_CONFIRMATION_LINK || this == EMAIL_ADDRESS_IN_USE || admin(); }

    /** #1363: about Clubroom itself, for its admins (the FORTY_TWO_APP_ family, #1361's expiry notices too). */
    public boolean admin() { return name().startsWith("FORTY_TWO_APP_"); }

    /** Security alerts: emailed even while the person is Busy (owner decision, 2026-12-03). */
    public boolean security() { return name().startsWith("TWO_FACTOR_") || name().startsWith("SIGN_IN_"); }

    /** About one of your support tickets: sent as a support email, from its own address (E17-S03). */
    public boolean support() { return name().startsWith("SUPPORT_"); }
}
